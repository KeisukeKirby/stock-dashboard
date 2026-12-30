// 仕様書 8 章のテスト。いつでも実行できる:  node scripts/test.js [--base <URL>] [--fresh] [--tune]
//   1. 確定済みの補充計画 (scripts/fixtures/*.json) を、同じ日のデータで再現する。差が出た行を一覧にする
//   2. 4.5 の振り分けの例 3 件が、同じ判断になる
//   3. データを取り始めてから結果が出るまでの時間 (60 秒以内)
//   4. --base に本番の URL を渡すと、本番の API で 1〜3 を確かめる
//   結果は scripts/test-results/ に書く (summary.md と、計画ごとの差の一覧 CSV)。
//   --tune を付けると、ランクの単位と区分の重みを変えて、確定済みの計画にいちばん近い組み合わせを探す。
// --base を省くと、Zort のデータは在庫ダッシュボードの API (読み取りだけ) から、そのほかはこのフォルダの関数から取る。
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const rules = require("../refill_rules.json");
const Engine = require("../public/engine.js");
const Data = require("../public/data.js");
const args = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
const BASE = opt("--base"), CACHE = path.join(__dirname, ".cache"), OUT = path.join(__dirname, "test-results");
const up = (s) => String(s || "").toUpperCase().replace(/\s+/g, " ").trim();

function localFetch(upstream) {
  const src = require("../api/source.js");
  return async (url) => {
    const u = new URL(url, "http://local");
    if (u.pathname === "/api/source") {
      return new Promise((ok) => { const res = { code: 200, setHeader() {}, status(c) { res.code = c; return res; }, json(o) { ok({ ok: res.code < 400, status: res.code, json: async () => o }); } }; src({ url: u.pathname + u.search }, res); });
    }
    if (u.pathname === "/api/orders") {
      const ym = u.searchParams.get("ym"), [y, m] = ym.split("-").map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return fetch(`${upstream}/api/zort-sales?orders=1&from=${ym}-01&to=${ym}-${String(last).padStart(2, "0")}&ch=.*`);
    }
    return fetch(upstream + u.pathname + u.search);
  };
}

async function loadData() {
  const file = path.join(CACHE, "data.json");
  if (!args.includes("--fresh") && !BASE && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 6 * 3600 * 1000) return { data: JSON.parse(fs.readFileSync(file, "utf8")), ms: null, cached: true };
  const t0 = Date.now();
  const data = await Data.load(BASE ? { base: BASE, rules } : { base: "", rules, fetch: localFetch(rules.sources.stockDashboard.replace(/\/$/, "")) });
  const ms = Date.now() - t0;
  if (!BASE) { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); }
  return { data, ms, cached: false };
}

// 計画の行 (Model・Color・Size) → 品番
function matcher(result) {
  const idx = {};
  for (const sku of result.skuList) { const p = result.products(sku); const k = `${up(p.model)}|${up(p.color)}|${up(p.size)}`; (idx[k] = idx[k] || []).push(p); }
  const norm = (m) => up(m).replace(/^(VFF|VIVO)\s+/, "").trim();
  const sizeAlt = (s) => [up(s), up(s).replace(/^(\d{2})-(\d{2})$/, "$2"), up(s) === "-" ? "-" : null].filter(Boolean);
  return (row, types) => {
    for (const m of [norm(row.model), "CP " + norm(row.model), "OLENO " + norm(row.model), norm(row.model).replace(/^CP /, "")]) for (const s of sizeAlt(row.size)) {
      const hit = (idx[`${m}|${up(row.color)}|${s}`] || []).filter((p) => !types || types.includes(p.type));
      if (hit.length) return hit;
    }
    return null;
  };
}

function reproduce(data, fx, r2) {
  const R = r2 || rules, st = R.stores[fx.store];
  const d = { ...data, asOf: fx.asOf, transfers: data.transfers.filter((t) => t.d < fx.asOf) };
  const probe = Engine.compute(d, R, { selected: [fx.store] });
  const find = matcher(probe);
  const office = {}, store = {}, plan = {}, unmatched = [], meta = {};
  for (const row of fx.rows) {
    const hit = find(row, st.types);
    if (!hit) { if (row.qty || row.stock) unmatched.push(row); continue; }
    // 同じ商品に品番が 2 つあるとき (V-Soul Black の BK と BK26 など) は、今オフィスに在庫があるほうに寄せる
    const p = hit.slice().sort((a, b) => probe.officeAll(b.sku) - probe.officeAll(a.sku))[0];
    office[p.sku] = (office[p.sku] || 0) + Math.max(0, row.office);
    store[p.sku] = (store[p.sku] || 0) + Math.max(0, row.stock);
    plan[p.sku] = (plan[p.sku] || 0) + row.qty;
    meta[p.sku] = row;
  }
  const res = Engine.compute(d, R, { selected: [fx.store], stockOverride: { office, stores: { [fx.store]: store } }, force: { [fx.store]: "send" } });
  const s = res.stores[fx.store], rows = [];
  let both = 0, exact = 0, onlyPlan = 0, onlyTool = 0, absDiff = 0, toolTotal = 0;
  for (const r of s.rows) {
    if (!(r.sku in plan)) continue;
    const a = plan[r.sku], b = r.qty;
    toolTotal += b;
    if (!a && !b) continue;
    absDiff += Math.abs(a - b);
    if (a && b) { both++; if (a === b) exact++; } else if (a) onlyPlan++; else onlyTool++;
    if (a === b) continue;
    let cause, detail;
    if (a && !b) {
      if (r.excluded) { cause = "rule: excluded"; detail = r.excluded; }
      else if (r.skipNote) { cause = "rule: no sale since last refill"; detail = r.skipNote; }
      else if (r.need > 0) { cause = "rule: scarce / rounding"; detail = r.reason.join(" ; "); }
      else if (!(r.avg > 0)) { cause = "manual: no sales at this store (display / size fill)"; detail = `grade ${r.grade}, company sold ${Math.round(r.company)}`; }
      else { cause = "rule: target months"; detail = `grade ${r.grade}, ${r.avg.toFixed(2)}/mo x ${r.target ? r.target.months.toFixed(2) : "-"} mo, stock ${r.stock}`; }
    } else if (!a && b) { cause = "rule: tool refills, plan did not"; detail = r.reason.join(" ; "); }
    else { cause = "quantity"; detail = r.reason.join(" ; "); }
    rows.push({ type: r.type, model: r.model, color: r.color, size: r.size, grade: r.grade, planGrade: meta[r.sku].grade || "", office: r.office + r.qty, stock: r.stock, avg: r.avg.toFixed(2), plan: a, tool: b, cause, detail });
  }
  const gr = { n: 0, same: 0 };
  for (const r of s.rows) { const m = meta[r.sku]; if (m && m.grade) { gr.n++; if (m.grade === r.grade) gr.same++; } }
  return { fx, planTotal: fx.total, toolTotal, both, exact, onlyPlan, onlyTool, absDiff, rows, unmatched, grade: gr, decision: Engine.compute(d, R, { selected: [fx.store], stockOverride: { office, stores: { [fx.store]: store } } }).stores[fx.store].decision, returns: s.totals.returns };
}

function allocationExamples(data) {
  const res = Engine.compute({ ...data, asOf: "2026-12-29" }, rules, {});
  const cases = [
    { name: "Oleno Arm Sleeve UL With Thumb Hole Black/Charcoal S", test: (p) => /THUMB HOLE/.test(up(p.model)) && /BLACK.*CHARCOAL/.test(up(p.color)) && up(p.size) === "S", expect: "no store", check: (sh) => ({ top: top(sh), ok: !rules.storeOrder.includes(top(sh)) }) },
    { name: "CP Arm Sleeves Camo Blue", test: (p) => /^CP ARM SLEEVES$/.test(up(p.model)) && /CAMO BLUE/.test(up(p.color)), expect: "no direct store (consignees lead)", check: (sh) => ({ top: top(sh), ok: top(sh) === "consign" }) },
    { name: "Oleno Ultimate TNG Black/Blue 25-27", test: (p) => /ULTIMATE TNG/.test(up(p.model)) && /BLACK.*BLUE/.test(up(p.color)) && /25-27|^27$/.test(up(p.size)), expect: "Central LP", check: (sh) => ({ top: top(sh), ok: top(sh) === "lp" }) },
  ];
  const top = (sh) => Object.entries(sh.by).sort((a, b) => b[1].score - a[1].score)[0][0];
  return cases.map((c) => {
    const skus = res.skuList.filter((s) => c.test(res.products(s)));
    const by = {}; let tot = 0;
    for (const s of skus) { const sh = res.share(s); for (const [k, v] of Object.entries(sh.by)) { by[k] = (by[k] || 0) + v.qty; tot += v.qty; } }
    const sh = { tot, by: Object.fromEntries(Object.entries(by).map(([k, q]) => { const kind = rules.stores[k] ? rules.stores[k].kind : k, w = rules.kinds[kind].weight; return [k, { qty: q, pct: (q / tot) * 100, weight: w, score: (q / tot) * 100 * w }]; })) };
    if (!tot) return { ...c, skus, ok: false, note: "no sales found since " + rules.allocation.shareFrom };
    const r = c.check(sh);
    return { name: c.name, expect: c.expect, skus, share: Object.entries(sh.by).sort((a, b) => b[1].score - a[1].score).map(([k, v]) => `${rules.stores[k] ? rules.stores[k].name : k} ${v.pct.toFixed(0)}% x${v.weight} = ${v.score.toFixed(0)}`).join(", "), top: r.top, ok: r.ok };
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { data, ms, cached } = await loadData();
  const fixtures = fs.readdirSync(path.join(__dirname, "fixtures")).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", f), "utf8")));
  const md = [`# Refill planner test results`, ``, `- Run: ${new Date().toISOString()}  rules ${rules.version}  data: ${BASE || "stock dashboard API (read-only) + local functions"}${cached ? " (cached)" : ""}`, `- Orders ${data.meta.counts.orders}, transfers ${data.meta.counts.transfers}, warehouses ${data.meta.counts.warehouses}; load errors: ${data.meta.errors.length ? data.meta.errors.join("; ") : "none"}`, ``];
  let fail = 0;

  md.push(`## 1. Confirmed plans, reproduced with the stock of the same day`, ``, `| Plan | Plan qty | Tool qty | Lines in both | Same qty | Only in plan | Only in tool | Sum of differences | Grade match | Tool decision | Unmatched rows |`, `|---|---|---|---|---|---|---|---|---|---|---|`);
  const reps = fixtures.map((fx) => reproduce(data, fx));
  for (const r of reps) {
    md.push(`| ${r.fx.label} | ${r.planTotal} | ${r.toolTotal} | ${r.both} | ${r.exact} | ${r.onlyPlan} | ${r.onlyTool} | ${r.absDiff} | ${r.grade.n ? `${r.grade.same}/${r.grade.n}` : "-"} | ${r.decision.send ? "send" : "skip: " + r.decision.reasons.map((x) => x.text).join("; ")} | ${r.unmatched.length} |`);
    const csv = ["Type,Model,Color,Size,Tool grade,Plan grade,Office stock,Store stock,Sold per month,Plan qty,Tool qty,Cause,Detail"].concat(r.rows.map((x) => [x.type, x.model, x.color, x.size, x.grade, x.planGrade, x.office, x.stock, x.avg, x.plan, x.tool, x.cause, x.detail].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")));
    fs.writeFileSync(path.join(OUT, `diff_${r.fx.id}.csv`), "\ufeff" + csv.join("\r\n"));
    const causes = {}; for (const x of r.rows) causes[x.cause] = (causes[x.cause] || 0) + 1;
    r.causes = causes;
  }
  md.push(``, `Differences by cause (rule difference or manual adjustment). Line-by-line lists: \`diff_<plan>.csv\`.`, ``);
  for (const r of reps) md.push(`- **${r.fx.label}**: ${Object.entries(r.causes).map(([k, n]) => `${k} ${n}`).join(", ") || "no difference"}${r.fx.returns ? `; returns: plan ${r.fx.returns}, tool ${r.returns}` : ""}${r.unmatched.length ? `; rows not matched to a SKU: ${r.unmatched.slice(0, 5).map((u) => `${u.model} ${u.color} ${u.size}`).join(" / ")}` : ""}`);

  md.push(``, `## 2. Allocation examples (4.5)`, ``, `| Item | Expected | Channel shares x weight (since ${rules.allocation.shareFrom}) | Result |`, `|---|---|---|---|`);
  for (const c of allocationExamples(data)) { if (!c.ok) fail++; md.push(`| ${c.name} | ${c.expect} | ${c.share || c.note} | ${c.ok ? "PASS" : "FAIL"} (top: ${c.top || "-"}) |`); }

  md.push(``, `## 3. Time`, ``);
  const t0 = Date.now(); Engine.compute(data, rules, {}); const cms = Date.now() - t0;
  if (ms != null) { md.push(`- Data load ${(ms / 1000).toFixed(1)} s + calculation ${(cms / 1000).toFixed(2)} s = ${((ms + cms) / 1000).toFixed(1)} s (limit 60 s): ${ms + cms < 60000 ? "PASS" : "FAIL"}`, `- Slowest request: ${Object.entries(data.meta.timing).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)} s`).join(", ")}`); if (ms + cms >= 60000) fail++; }
  else md.push(`- Calculation ${(cms / 1000).toFixed(2)} s (data from cache; run with --fresh to time the data load)`);
  if (data.meta.errors.length) fail++;

  if (args.includes("--tune")) {
    md.push(``, `## Tuning: which grade unit and weights come closest to the confirmed plans`, ``, `| Grade unit | Dept-own weight | Dept weight | Sum of differences (all plans) | Grade match |`, `|---|---|---|---|---|`);
    for (const level of ["sku", "modelColor", "model"]) for (const [w1, w2] of [[0.85, 0.7], [1, 1], [0.7, 0.5]]) {
      const r2 = JSON.parse(JSON.stringify(rules)); r2.grade.level = level; r2.kinds.deptOwn.weight = w1; r2.kinds.dept.weight = w2;
      const rs = fixtures.map((fx) => reproduce(data, fx, r2));
      md.push(`| ${level} | ${w1} | ${w2} | ${rs.reduce((a, r) => a + r.absDiff, 0)} | ${rs.reduce((a, r) => a + r.grade.same, 0)}/${rs.reduce((a, r) => a + r.grade.n, 0)} |`);
    }
  }
  fs.writeFileSync(path.join(OUT, "summary.md"), md.join("\n") + "\n");
  console.log(md.join("\n"));
  console.log(`\n${fail ? "FAILED checks: " + fail : "All pass/fail checks passed"} (plan reproduction is reported as differences, not pass/fail)`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
