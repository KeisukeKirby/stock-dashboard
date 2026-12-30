/* 補充提案ページの画面。計算は engine.js、データの読み込みは data.js。
   流れ: 店を選ぶ → 「補充内容を作る」 → 表を確かめる・直す → Excel → 承認 → Zort の移動伝票 → LINE */
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const LS = { lang: "refill.lang", local: "refill.local.v1", by: "refill.by" };
  let lang = localStorage.getItem(LS.lang) || "ja";
  const t = (k, v) => String((window.I18N[lang] || {})[k] || window.I18N.en[k] || k).replace(/\{(\w+)\}/g, (_, x) => (v && v[x] != null ? v[x] : ""));
  const S = { rules: null, data: null, result: null, shared: { configured: false, edits: {}, approvals: [], arrivals: {}, force: {} }, selected: new Set(), tab: "plan", store: null, showAll: false, busy: false, progress: [], loadSec: null, error: null, working: null };
  const today = () => RefillData.today();
  const refillDate = (id) => Refill.nextRefill(S.rules.stores[id], today());
  const runKey = (id) => `${id}|${S.result && S.result.stores[id] ? S.result.stores[id].refillDate : refillDate(id)}`;
  const dayName = (d) => new Intl.DateTimeFormat(lang === "ja" ? "ja-JP" : lang === "th" ? "th-TH" : "en-GB", { weekday: "short", timeZone: "UTC" }).format(new Date(d + "T00:00:00Z"));
  const dlabel = (d) => `${d.slice(5).replace("-", "/")} (${dayName(d)})`;
  const num = (v, dec) => (v == null || v === "" || !isFinite(v) ? "" : dec != null ? Number(v).toFixed(dec) : Number.isInteger(v) ? String(v) : Number(v).toFixed(1));

  // ---- 共有の保存 (Upstash。未設定のときはこのブラウザだけ) ----
  const api = async (path, body) => {
    const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
    let j = null; try { j = await r.json(); } catch (_) {}
    if (!r.ok && !(j && (j.results || j.configured === false))) throw new Error((j && j.error) || `HTTP ${r.status}`);
    return j || {};
  };
  const saveLocal = () => { if (!S.shared.configured) localStorage.setItem(LS.local, JSON.stringify({ edits: S.shared.edits, approvals: S.shared.approvals, arrivals: S.shared.arrivals, force: S.shared.force })); };
  async function loadShared() {
    let j = null; try { j = await api("api/state"); } catch (_) {}
    if (j && j.configured && !j.error) S.shared = { configured: true, edits: j.edits || {}, approvals: j.approvals || [], arrivals: j.arrivals || {}, force: j.force || {} };
    else { let l = {}; try { l = JSON.parse(localStorage.getItem(LS.local) || "{}"); } catch (_) {} S.shared = { configured: false, edits: l.edits || {}, approvals: l.approvals || [], arrivals: l.arrivals || {}, force: l.force || {} }; }
  }
  async function saveShared(b) {
    const now = new Date().toISOString(), run = `${b.store}|${b.refillDate}`;
    if (b.type === "edit") { const cur = (S.shared.edits[run] = S.shared.edits[run] || {}); if (b.qty == null) delete cur[b.sku]; else cur[b.sku] = { qty: b.qty, auto: b.auto, reason: b.reason, by: b.by, at: now }; }
    if (b.type === "force") { if (b.value) S.shared.force[run] = b.value; else delete S.shared.force[run]; }
    if (b.type === "arrival") { if (b.date) S.shared.arrivals[b.po] = b.date; else delete S.shared.arrivals[b.po]; }
    saveLocal();
    if (S.shared.configured) { try { await api("api/state", b); } catch (e) { S.error = e.message; } }
  }

  // ---- 計算 ----
  function compute() {
    if (!S.data) return;
    const overrides = {}, force = {};
    for (const id of S.rules.storeOrder) {
      const k = `${id}|${Refill.nextRefill(S.rules.stores[id], S.data.asOf)}`, e = S.shared.edits[k] || {};
      overrides[id] = Object.fromEntries(Object.entries(e).map(([sku, v]) => [sku, v.qty]));
      if (S.shared.force[k]) force[id] = S.shared.force[k];
    }
    S.result = Refill.compute(S.data, S.rules, { selected: [...S.selected], overrides, force, arrivals: S.shared.arrivals });
    if (!S.store || !S.selected.has(S.store)) S.store = S.result.order.find((id) => S.selected.has(id)) || null;
  }
  async function make() {
    if (S.busy || !S.selected.size) return;
    S.busy = true; S.progress = []; S.error = null; render();
    const t0 = Date.now();
    try {
      const [data] = await Promise.all([RefillData.load({ base: "", rules: S.rules, onProgress: (label, ok) => { S.progress.push({ label, ok }); render(); } }), loadShared()]);
      S.data = data; S.loadSec = (Date.now() - t0) / 1000;
      compute();
      S.loadSec = (Date.now() - t0) / 1000;
    } catch (e) { S.error = String(e.message || e); }
    S.busy = false; render();
  }

  // ---- 表の列 (画面と Excel で同じ定義を使う) ----
  const editOf = (id, sku) => (S.shared.edits[runKey(id)] || {})[sku];
  const reasonText = (id, r) => { const e = r.manual ? editOf(id, r.sku) : null; return (e ? [`Edited by hand: ${e.auto} -> ${e.qty}${e.reason ? ` (${e.reason})` : ""}${e.by ? ` - ${e.by}` : ""}`] : []).concat(r.reason).join(" ; "); };
  const item = [{ h: "Model", v: (r) => r.model, w: 24 }, { h: "Color", v: (r) => r.color, w: 20 }, { h: "Size", v: (r) => r.size, w: 8 }];
  const arrival = { h: "Next arrival (qty)", v: (r) => (r.arrival ? `${r.arrival.d} (${r.arrival.q})` : ""), w: 16 };
  function refillCols(id, st) {
    return [...item, { h: "Grade", v: (r) => r.grade, w: 7 },
      { h: "Last refill date", v: (r) => (r.lastRefill ? r.lastRefill.d : ""), w: 12 },
      { h: "Last refill QTY", v: (r) => (r.lastRefill ? r.lastRefill.q : null), n: 1, sum: 1 },
      { h: "Stock after last refill", v: (r) => r.stockAfterLast, n: 1, sum: 1 },
      { h: "Sold since last refill", v: (r) => r.soldSince, n: 1, sum: 1 },
      { h: "Store stock now", v: (r) => r.stock, n: 1, sum: 1 },
      { h: "In transit", v: (r) => r.transit, n: 1, sum: 1 },
      { h: "Sold per month", v: (r) => r.avg, n: 1, dec: 2, sum: 1 },
      ...(st.rows.some((r) => r.pp) ? [{ h: "Sold at store (POS) this year", v: (r) => r.pp && r.pp.pos, n: 1, sum: 1 }, { h: "Weekend online shipment", v: (r) => r.pp && r.pp.weekend, n: 1, sum: 1 }] : []),
      { h: "Office stock", v: (r) => r.office, n: 1, sum: 1 }, arrival,
      { h: "Refill QTY", v: (r) => r.qty, n: 1, sum: 1, edit: 1 },
      { h: "Stock after refill", v: (r) => r.stockAfter, n: 1, sum: 1 },
      { h: "Months of stock after refill", v: (r) => r.mosAfter, n: 1, dec: 1 },
      { h: "Reason", v: (r) => reasonText(id, r), wide: 1, w: 90 }];
  }
  const excludedCols = [...item, { h: "Grade", v: (r) => r.grade, w: 7 }, { h: "Store stock now", v: (r) => r.stock, n: 1, sum: 1 }, { h: "In transit", v: (r) => r.transit, n: 1, sum: 1 }, { h: "Sold per month", v: (r) => r.avg, n: 1, dec: 2 }, { h: "Office stock", v: (r) => r.officeAll, n: 1, sum: 1 }, { h: "Why not refilled", v: (r) => r.why, wide: 1, w: 70 }];
  const noOfficeCols = [...item, { h: "Grade", v: (r) => r.grade, w: 7 }, { h: "Store stock now", v: (r) => r.stock, n: 1, sum: 1 }, { h: "In transit", v: (r) => r.transit, n: 1, sum: 1 }, { h: "Sold per month", v: (r) => r.avg, n: 1, dec: 2 }, { h: "Wanted QTY", v: (r) => r.need, n: 1, sum: 1 }, arrival];
  const returnCols = [...item, { h: "Store stock now", v: (r) => r.stock, n: 1, sum: 1 }, { h: "Keep", v: (r) => r.keep, n: 1, sum: 1 }, { h: "Return QTY", v: (r) => r.qty, n: 1, sum: 1 }, { h: "Sold per month", v: (r) => r.avg, n: 1, dec: 2 }, { h: "Sold at store (POS) this year", v: (r) => r.pp && r.pp.pos, n: 1, sum: 1 }, { h: "Weekend online shipment", v: (r) => r.pp && r.pp.weekend, n: 1, sum: 1 }, { h: "Office stock", v: (r) => r.office, n: 1, sum: 1 }, { h: "Reason", v: (r) => r.reason, wide: 1, w: 70 }];
  const moveCols = [...item, { h: "Store stock now", v: (r) => r.stock, n: 1, sum: 1 }, { h: "Sold per month", v: (r) => r.avg, n: 1, dec: 2 }, { h: "Could move", v: (r) => r.moveCandidate, n: 1, sum: 1 }];
  const specialCols = [...item, { h: "Company sold this year", v: (r) => r.company, n: 1, sum: 1 }, { h: "of which special periods (10.10 / 11.11 / 12.12)", v: (r) => r.companySpecial, n: 1, sum: 1 }, { h: "Company sold per month", v: (r) => r.companyAvg, n: 1, dec: 2 }];
  function allocRows(id, st) {
    const nm = (k) => (S.rules.stores[k] ? S.rules.stores[k].name : (S.rules.kinds[k] || {}).label || k);
    return st.allocation.map((a) => { const p = S.result.products(a.sku); return { model: p.model, color: p.color, size: p.size, office: a.office, reserve: a.reserve, avail: a.avail, totalNeed: a.totalNeed, need: a.needs[id], grant: a.grant[id], share: Object.entries(a.share.by).sort((x, y) => y[1].score - x[1].score).map(([k, v]) => `${nm(k)} ${v.pct.toFixed(0)}% x${v.weight}`).join(", ") }; });
  }
  const allocCols = [...item, { h: "Office stock", v: (r) => r.office, n: 1 }, { h: "Kept at office", v: (r) => r.reserve, n: 1 }, { h: "Can send", v: (r) => r.avail, n: 1 }, { h: "Wanted by all stores", v: (r) => r.totalNeed, n: 1 }, { h: "Wanted by this store", v: (r) => r.need, n: 1, sum: 1 }, { h: "Given to this store", v: (r) => r.grant, n: 1, sum: 1 }, { h: "Sales share x weight (by channel)", v: (r) => r.share, wide: 1, w: 80 }];
  const instrCols = [{ h: "Company", v: (r) => r.acc, w: 9 }, { h: "From", v: (r) => r.from, w: 16 }, { h: "Code", v: (r) => r.code, w: 26 }, { h: "Model", v: (r) => r.model, w: 24 }, { h: "Color", v: (r) => r.color, w: 20 }, { h: "Size", v: (r) => r.size, w: 8 }, { h: "Qty", v: (r) => r.qty, n: 1, sum: 1 }];
  function instrRows(st) {
    return Refill.instruction(st).sort((a, b) => a.model.localeCompare(b.model) || a.color.localeCompare(b.color) || Refill.sizeRank(a.size) - Refill.sizeRank(b.size) || (a.size < b.size ? -1 : 1));
  }
  const totalOf = (cols, rows) => cols.map((c, i) => (c.sum ? Math.round(rows.reduce((a, r) => a + (Number(c.v(r)) || 0), 0) * 100) / 100 : i === 0 ? "Total" : ""));

  function table(cols, rows, o) {
    o = o || {};
    if (!rows.length) return `<p class="note">${esc(t("noLines"))}</p>`;
    const tot = totalOf(cols, rows);
    const cell = (c, r) => {
      const v = c.v(r);
      if (c.edit && o.edit) return `<td class="n"><input class="q" type="number" min="0" step="1" value="${esc(v)}" data-act="qty" data-sku="${esc(r.sku)}">${r.manual ? `<button class="x" title="${esc(t("reset"))}" data-act="reset" data-sku="${esc(r.sku)}">×</button>` : ""}</td>`;
      return `<td class="${c.n ? "n" : c.wide ? "wide" : ""}">${esc(c.n ? num(v, c.dec) : v)}</td>`;
    };
    return `<div class="scroll"><table><thead><tr>${cols.map((c) => `<th class="${c.n ? "n" : ""}">${esc(c.h)}</th>`).join("")}</tr></thead><tbody>
      <tr class="total">${cols.map((c, i) => `<td class="${c.n ? "n" : ""}">${esc(c.n ? num(tot[i], c.dec) : tot[i])}</td>`).join("")}</tr>
      ${rows.map((r) => `<tr class="${r.manual ? "manual" : ""}${o.edit && !(r.qty > 0) ? " zero" : ""}">${cols.map((c) => cell(c, r)).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  // ---- 7 章のチェック ----
  function checksOf(id) {
    const st = S.result.stores[id], ins = Refill.instruction(st), out = [];
    const sumLines = st.lines.reduce((a, r) => a + r.qty, 0), sumIns = ins.reduce((a, r) => a + r.qty, 0);
    out.push({ label: t("checkTotals"), ok: sumLines === st.totals.qty && st.lines.length === st.totals.lines, text: `${st.totals.qty} / ${sumLines}` });
    out.push({ label: t("checkInstr"), ok: sumIns === st.totals.qty, text: `${sumIns} / ${st.totals.qty}` });
    const over = st.lines.filter((r) => r.qty > r.office);
    out.push({ label: t("checkOver"), ok: !over.length, text: over.length ? over.slice(0, 5).map((r) => `${r.model} ${r.color} ${r.size}`).join(", ") : "0" });
    const bad = Object.entries(S.result.officeTotals).filter(([, v]) => !v.ok);
    out.push({ label: t("checkOffice"), ok: !bad.length, text: Object.entries(S.result.officeTotals).map(([k, v]) => `${k.replace("|", " ")} ${v.used}${v.ok ? "" : ` (Zort ${v.zort})`}`).join(" / ") });
    for (const c of st.checks) out.push({ label: `${c.model} ${c.color} ${c.size}`, ok: false, text: c.text });
    return out;
  }
  const globalChecks = () => {
    const m = S.data.meta, out = [];
    if (m.errors.length) out.push({ cls: "bad", text: `${t("loadErrors")}: ${m.errors.join(" / ")}` });
    if (m.stockStale) out.push({ cls: "", text: t("checkStale") });
    if (m.dept && m.dept.precise === false) out.push({ cls: "", text: t("deptApprox") + (m.dept.warn && m.dept.warn.length ? ` (${m.dept.warn.join("; ")})` : "") });
    if (S.result.negatives.length) out.push({ cls: "", text: `${t("checkNeg")}: ${S.result.negatives.length}` });
    if (!S.shared.configured) out.push({ cls: "", text: t("localOnly") });
    return out;
  };
  const approvalOf = (id) => { const k = runKey(id); return S.shared.approvals.find((a) => `${a.store}|${a.refillDate}` === k); };

  // ---- 画面 ----
  function planView() {
    const R = S.rules, td = today();
    let h = `<section class="card"><h2>${esc(t("pickStores"))}</h2><div class="stores">`;
    for (const id of R.storeOrder) {
      const st = R.stores[id], d = refillDate(id), dl = Refill.deadlineOf(st, d, R);
      h += `<label><input type="checkbox" data-act="pick" data-id="${id}" ${S.selected.has(id) ? "checked" : ""}><span><b>${esc(st.name)}</b> <span class="chip mute">${esc(R.kinds[st.kind].label)}</span>
        <small>${esc(t("refillDay"))}: ${esc(dlabel(d))}</small><small>${esc(t("deadline"))}: ${esc(dlabel(dl.date))}${dl.hour != null ? ` ${dl.hour}:00` : ""} · ${esc(t(dl.type === "notify" ? "deadlineNotify" : "deadlineInstruct"))}</small></span></label>`;
    }
    h += `</div><button class="primary" data-act="make" ${S.busy || !S.selected.size ? "disabled" : ""}>${esc(S.busy ? t("making") : S.result ? t("again") : t("make"))}</button>`;
    if (S.progress.length && (S.busy || S.progress.some((p) => !p.ok))) h += `<div class="progress">${S.progress.map((p) => `<span class="chip ${p.ok ? "" : "bad"}">${esc(p.label)}</span>`).join("")}</div>`;
    if (S.error) h += `<div class="banner bad">${esc(S.error)}</div>`;
    h += `</section>`;
    if (!S.result) return h + `<p class="note">${esc(td)} · ${esc(td && dayName(td))}</p>`;

    const m = S.data.meta;
    h += `<section class="card"><h2>${esc(t("summary"))}</h2><p class="note">${esc(t("dataAt", { stock: m.stockAt ? String(m.stockAt).replace("T", " ").slice(0, 16) : S.data.asOf, orders: m.counts.orders, sec: S.loadSec != null ? S.loadSec.toFixed(1) : "-" }))}</p>`;
    for (const c of globalChecks()) h += `<div class="banner ${c.cls}">${esc(c.text)}</div>`;
    h += `<div class="scroll"><table><thead><tr><th>${esc(t("store"))}</th><th>${esc(t("refillDay"))}</th><th>${esc(t("decision"))}</th><th class="n">${esc(t("qty"))}</th><th class="n">${esc(t("lines"))}</th><th class="n">${esc(t("shoes"))}</th><th class="n">${esc(t("transit"))}</th><th class="n">${esc(t("needCheck"))}</th><th>${esc(t("status"))}</th></tr></thead><tbody>`;
    const sel = S.result.order.filter((id) => S.selected.has(id));
    h += `<tr class="total"><td>${esc(t("total"))}</td><td></td><td></td><td class="n">${sel.reduce((a, id) => a + S.result.stores[id].totals.qty, 0)}</td><td class="n">${sel.reduce((a, id) => a + S.result.stores[id].totals.lines, 0)}</td><td class="n">${sel.reduce((a, id) => a + S.result.stores[id].totals.shoes, 0)}</td><td class="n">${sel.reduce((a, id) => a + S.result.stores[id].totals.transit, 0)}</td><td class="n">${sel.reduce((a, id) => a + checksOf(id).filter((c) => !c.ok).length, 0)}</td><td></td></tr>`;
    for (const id of sel) {
      const st = S.result.stores[id], d = st.decision, ap = approvalOf(id), why = d.reasons.map((r) => r.text).concat(d.notes.map((n) => n.text)).join(" ; ");
      h += `<tr><td><b>${esc(st.name)}</b></td><td>${esc(dlabel(st.refillDate))}</td><td style="white-space:normal"><span class="chip ${d.send ? "" : "warn"}">${esc(t(d.send ? "send" : "skip"))}</span> ${d.forced ? `<span class="chip mute">${esc(t("thisWeek"))}</span> ` : ""}${esc(why)}</td>
        <td class="n">${st.totals.qty}</td><td class="n">${st.totals.lines}</td><td class="n">${st.totals.shoes}</td><td class="n">${st.totals.transit}</td><td class="n">${checksOf(id).filter((c) => !c.ok).length}</td><td><span class="chip ${ap ? "" : "mute"}">${esc(t(ap ? "approved" : "notApproved"))}</span></td></tr>`;
    }
    h += `</tbody></table></div></section>`;
    if (!sel.length) return h;

    const id = S.store, st = S.result.stores[id], d = st.decision, ap = approvalOf(id), fv = S.shared.force[runKey(id)] || "";
    h += `<section class="card"><div class="stabs">${sel.map((x) => `<button class="${x === id ? "on" : ""}" data-act="store" data-id="${x}">${esc(S.result.stores[x].name)} <span class="chip ${S.result.stores[x].totals.qty ? "" : "mute"}">${S.result.stores[x].totals.qty}</span></button>`).join("")}</div>`;
    h += `<div class="banner ${d.send ? "ok" : ""}"><b>${esc(t(d.send ? "send" : "skip"))}</b> — ${esc(st.name)} · ${esc(t("refillDay"))} ${esc(dlabel(st.refillDate))} · ${st.totals.qty} pcs / ${st.totals.lines} lines${d.reasons.length || d.notes.length ? "<br>" + esc(d.reasons.map((r) => r.text).concat(d.notes.map((n) => n.text)).join(" ; ")) : ""}</div>`;
    h += `<div class="row"><span>${esc(t("thisWeek"))}:</span><span class="seg">${[["", "auto"], ["send", "forceSend"], ["skip", "forceSkip"]].map(([v, k]) => `<button class="${fv === v ? "on" : ""}" data-act="force" data-v="${v}" ${ap ? "disabled" : ""}>${esc(t(k))}</button>`).join("")}</span><span class="sp"></span>
      <button class="plain" data-act="excel">${esc(t("excel"))}</button><button class="primary" data-act="approve" ${ap || !st.totals.qty || S.working ? "disabled" : ""}>${esc(S.working || t("approve"))}</button></div>`;
    if (ap) {
      h += `<div class="banner ok">${esc(t("approvedAt", { at: new Date(ap.at).toLocaleString(), by: ap.by }))} · ${ap.totals && ap.totals.qty} pcs`;
      for (const x of ap.dn || []) h += `<br>${esc(!x.ok ? t("dnFail", { err: x.error }) : x.dryRun ? `${t("dnDry")} — ${x.account} ${x.number || ""} ${x.from} → ${x.to}, ${x.qty} pcs` : t("dnMade", { no: `${x.number} (${x.account}: ${x.from} → ${x.to}, ${x.qty} pcs)` }))}`;
      if (ap.dnError) h += `<br>${esc(t("dnFail", { err: ap.dnError }))}`;
      if (ap.notify) h += `<br>${esc(ap.notify.configured === false ? t("lineOff") : ap.notify.ok ? t("lineSent") : t("lineFail", { err: ap.notify.error || "" }))}`;
      h += `</div>`;
    }
    const cols = refillCols(id, st), rows = S.showAll ? st.rows.filter((r) => !r.excluded) : st.lines;
    h += `<details open><summary>${esc(t("secRefill"))} (${st.totals.qty})</summary><label class="note"><input type="checkbox" data-act="showAll" ${S.showAll ? "checked" : ""}> ${esc(t("showAll"))}</label>${table(cols, rows, { edit: !ap })}</details>`;
    const ck = checksOf(id), nbad = ck.filter((c) => !c.ok).length;
    h += `<details ${nbad ? "open" : ""}><summary>${esc(t("secChecks"))} (${nbad ? `${t("needCheck")} ${nbad}` : t("checkOk")})</summary><div class="scroll"><table><tbody>${ck.map((c) => `<tr><td><span class="chip ${c.ok ? "" : "bad"}">${c.ok ? "OK" : "CHECK"}</span></td><td>${esc(c.label)}</td><td class="wide">${esc(c.text)}</td></tr>`).join("")}</tbody></table></div></details>`;
    const sec = (key, n, body) => (n ? `<details><summary>${esc(t(key))} (${n})</summary>${body}</details>` : "");
    h += sec("secReturns", st.returns.length, table(returnCols, st.returns));
    h += sec("secExcluded", st.excluded.length, table(excludedCols, st.excluded));
    h += sec("secNoOffice", st.noOffice.length, table(noOfficeCols, st.noOffice));
    h += sec("secAlloc", st.allocation.length, table(allocCols, allocRows(id, st)));
    h += sec("secMove", st.moveCandidates.length, table(moveCols, st.moveCandidates));
    h += sec("secSpecial", st.special.length, table(specialCols, st.special));
    h += `</section>`;
    if (S.shared.approvals.length) h += `<section class="card"><details><summary>${esc(t("secHistory"))} (${S.shared.approvals.length})</summary><div class="scroll"><table><thead><tr><th>Approved at</th><th>Store</th><th>Refill date</th><th class="n">Qty</th><th>By</th><th>Delivery Note</th></tr></thead><tbody>${S.shared.approvals.map((a) => `<tr><td>${esc(new Date(a.at).toLocaleString())}</td><td>${esc(a.storeName || a.store)}</td><td>${esc(a.refillDate)}</td><td class="n">${esc(a.totals && a.totals.qty)}</td><td>${esc(a.by)}</td><td>${esc((a.dn || []).map((x) => (x.ok ? `${x.number || ""}${x.dryRun ? " (dry run)" : ""}` : `failed: ${x.error}`)).join(", "))}</td></tr>`).join("")}</tbody></table></div></details></section>`;
    return h;
  }

  function arrivalsView() {
    if (!S.data) return `<section class="card"><p class="note">${esc(t("needData"))}</p></section>`;
    const pos = {};
    for (const it of S.data.po) for (const l of it.lines || []) { if (!l.po || !l.etd) continue; const p = (pos[l.po] = pos[l.po] || { po: l.po, etd: l.etd, qty: 0 }); p.qty += l.qty || 0; if (l.etd < p.etd) p.etd = l.etd; }
    const calc = (etd) => { const d = new Date(etd + "T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() + (S.rules.leadTimeMonths.vff || 1)); return d.toISOString().slice(0, 10); };
    const list = Object.values(pos).sort((a, b) => (a.etd < b.etd ? -1 : 1));
    return `<section class="card"><h2>${esc(t("tabArrivals"))}</h2><p class="note">${esc(t("arrivalsNote"))}</p><div class="scroll"><table><thead><tr><th>${esc(t("po"))}</th><th>${esc(t("etd"))}</th><th class="n">${esc(t("qty"))}</th><th>${esc(t("arrivalCalc"))}</th><th>${esc(t("arrivalOver"))}</th></tr></thead><tbody>${list.map((p) => `<tr class="${S.shared.arrivals[p.po] ? "manual" : ""}"><td>${esc(p.po)}</td><td>${esc(p.etd)}</td><td class="n">${p.qty}</td><td>${esc(calc(p.etd))}</td><td><input type="date" value="${esc(S.shared.arrivals[p.po] || "")}" data-act="arrival" data-po="${esc(p.po)}"></td></tr>`).join("") || `<tr><td colspan="5">${esc(t("noLines"))}</td></tr>`}</tbody></table></div></section>`;
  }

  // ルールのタブ (日本語で今の設定を見せる)
  function rulesView() {
    const R = S.rules, P = '<span class="prov">【仮】</span>', wd = ["日", "月", "火", "水", "木", "金", "土"], ty = { vff: "VFF の靴", vivo: "Vivo の靴", socks: "ソックス", oleno: "Oleno", coolcore: "Coolcore" };
    const tb = (head, rows) => `<div class="scroll"><table><thead><tr>${head.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    const kv = (rows) => tb(["項目", "今の設定"], rows);
    const wh = (l) => (l || []).map(([a, w]) => `${esc(a)}「${esc(w)}」`).join(" + ");
    const il = (l) => (l || []).map((x) => `${esc(x.model)}${x.colors && x.colors !== "*" ? `(${esc(x.colors.join("・"))})` : x.colors === "*" ? "(全色)" : ""}`).join("、") || "なし";
    const fac = (l, f, u) => l.map((x) => `${x[f] != null ? `${x[f]}${u}未満` : "それ以上"} → ×${x.factor}`).join(" / ");
    let h = `<section class="card rules"><h2>${esc(t("tabRules"))} <span class="chip mute">v${esc(R.version)}</span></h2><p class="note">${esc(t("rulesNote"))}</p>`;
    h += `<h3>店と補充日</h3>` + tb(["店", "区分", "補充日", "扱う商品", "在庫の読み先", "補充元の会社 → 伝票の倉庫", "補充単位(単位・最小)", "伝票の頭", "保管の上限", "この店で扱わない商品"], R.storeOrder.map((id) => { const s = R.stores[id]; return [`<b>${esc(s.name)}</b>`, esc(R.kinds[s.kind].label), s.refill.weekday != null ? `毎週 ${wd[s.refill.weekday]}曜` : `毎月 ${s.refill.monthDays.join("・")} 日`, s.types.map((x) => ty[x]).join("、") + (s.onlyModels ? `<br>(${Object.entries(s.onlyModels).map(([k, v]) => `${ty[k]}は ${esc(v.join("・"))} のみ`).join("、")})` : ""), s.consign ? `在庫ダッシュボードの在庫表「${esc(s.consign)}」` : wh(s.stock), Object.entries(s.dn).map(([a, w]) => `${esc(a)} → ${esc(w)}`).join("<br>"), Object.entries(s.units).map(([k, v]) => `${ty[k]}: ${v[0]} 個単位・最小 ${v[1]}`).join("<br>"), esc(s.dnPrefix.join("・")), s.storageLimit == null ? "なし(空欄)" : s.storageLimit, il(s.exclude)]; }));
    h += `<h3>オフィス在庫の読み先</h3>` + kv(Object.entries(R.office.sources).map(([k, v]) => [ty[k], wh(v)]).concat([["会社をまたいだ補充", "しない(その会社に店の倉庫があるときだけ、その会社の在庫を使う)"], ["保留倉庫「" + esc(R.holdWarehouse.name) + "」", `移した分は元の店の在庫として数える(直近 ${R.holdWarehouse.windowDays} 日)`], ["マイナスの在庫", "0 として計算"]]));
    h += `<h3>ランク(その店の月平均の販売数)</h3>` + kv([["S", `モデル全体の全社販売が月 ${R.grade.sModelCompanyPerMonth} 以上`], ["A", `月 ${R.grade.A} 以上`], ["B", `月 ${R.grade.B} 以上`], ["C / D", `それ未満 / 販売なし`], ["月平均を出す単位", { sku: "品番(サイズ)ごと", modelColor: "モデル × 色ごと", model: "モデルごと" }[R.grade.level]], ["補充の対象にするランク", R.grade.refill.join("・")], ["ランクにかかわらず置くモデル", esc(R.grade.alwaysCarry.join("、"))], ["月平均の計算", `今年最初に売れた日から今日までの販売数 ÷ 月数(最低 1 か月。1 か月 = ${R.monthDays} 日)`]]);
    h += `<h3>目標の在庫月数 = (補充の間隔 + 安全在庫) × 係数</h3>` + kv([["補充の間隔", `毎週の店 ${R.target.interval.weekly} か月 / 月 2 回の店 ${R.target.interval.twiceMonthly} か月`], ["安全在庫(月)", Object.entries(R.target.safety).map(([k, v]) => `${k}: ${v}`).join(" / ")], ["オフィス在庫の係数(全社の何か月分あるか)", fac(R.target.officeCover, "below", " か月")], ["次回入荷の係数(入荷まで)", fac(R.target.arrival, "withinMonths", " か月")], ["商品タイプの係数", Object.entries(R.target.type).map(([k, v]) => `${ty[k]} ×${v}`).join(" / ")], [`人気サイズ ${P}`, `全社で今年 ${R.target.popularSize.companySoldThisYear} 足以上売れたサイズは、店の在庫が 0 なら 1 足置く`], ["オフィス在庫が 0 のとき", `店の在庫は最大 ${R.target.officeZeroMaxStoreStock}`], ["前回の補充から 1 つも売れていない商品", R.target.skipIfNoSaleSinceLastRefill ? "補充しない" : "補充する"]]);
    h += `<h3>新商品</h3>` + kv([["新商品とみなす期間", `販売開始から ${R.newProducts.withinMonths} か月`], ["埋めるサイズ", `${esc(R.newProducts.sizes.join("・"))} を各 ${R.newProducts.fillQty} 足`], ["発売前に指定するモデル", il(R.newProducts.list)]]);
    const PPR = R.paradisePark, w = PPR.weekendOnline;
    h += `<h3>Paradise Park</h3>` + kv([["店に残す数", `販売 ${PPR.keepMonths} か月分(最低 ${PPR.keepMin})。超える分は返品の候補`], ["1 サイズあたりの補充の上限", PPR.refillMaxPerSize], ["余った在庫を置く条件", `オフィスに ${PPR.surplusOfficeMonths} か月分以上あるとき`], ["週末のオンライン発送", `${wd[w.from.weekday]} ${w.from.hour}:00 〜 ${wd[w.to.weekday]} ${w.to.hour}:00 の ${esc(w.channels.join("・"))} は店の在庫から発送(${w.since} から。特別期間の週末は${w.excludeSpecialPeriods ? "除く" : "含む"})`]]);
    h += `<h3>在庫が少ない商品の振り分け</h3>` + kv([[`オフィスに残す数 ${P}`, R.allocation.officeReserve], ["販売比率を見る期間", `${R.allocation.shareFrom} から`], [`区分の重み ${P}`, Object.values(R.kinds).map((k) => `${k.label} ${k.weight}`).join(" / ")], [`送らない比率 ${P}`, `販売比率が ${R.allocation.minSharePct}% 未満の店には送らない`], ["計算の順番", "K Village が最初。ほかは直近 4 週間の販売ペースが速い順"]]);
    h += `<h3>今回は補充しない条件</h3>` + kv([[`靴の合計 ${P}`, `${R.skip.minShoePairs} 足未満`], [`百貨店・百貨店内の自社店舗 ${P}`, `直近 7 日の販売が ${R.kinds.dept.weeklyMinSold} 未満`], ["前回の補充の直後", `${R.skip.recentDays} 日以内で、その後の販売が ${R.skip.recentMinSold} 未満`], ["例外", "S・A ランクが欠品しているときは出す。画面の「この回だけ」で出す・出さないを切り替えられる"], ["倉庫の 1 日の作業量の上限", R.limits.warehouseDailyQty == null ? "なし(空欄)" : R.limits.warehouseDailyQty]]);
    h += `<h3>補充しない商品</h3>` + kv([["販売終了", il(R.discontinued)], ["Coolcore の旧商品", "名前に CP が付かないもの(イベントで売り切る)"], ["店に在庫がある色だけ補充するモデル", esc(R.storeColorOnly.models.join("、"))], ["返品した商品", `返品から ${R.returnBlockDays} 日は補充しない`]]);
    h += `<h3>特別期間(除かずに計算し、別に表示)</h3>` + tb(["名前", "期間"], R.specialPeriods.map((p) => [esc(p.name), `${p.from} 〜 ${p.to}`]));
    h += `<h3>入荷と通知</h3>` + kv([["VFF のタイ着の予定", `ETD + ${R.leadTimeMonths.vff} か月(「入荷予定」タブで上書きできる)`], ["Oleno の納期", `${R.leadTimeMonths.oleno} か月`], ["百貨店への連絡の締め切り", `補充日の ${R.notify.deptDaysBefore} 日前`], ["倉庫への指示の締め切り", `補充日の ${R.notify.directHour}:00`], ["承認する人", `${esc(R.approval.by)}(ボタン 1 つ・パスワードなし)`]]);
    h += `<h3>販売の区分</h3>` + kv([["オンライン", esc(R.channels.onlineChannels.join("、"))], ["イベント", esc(R.channels.eventWarehouses.join("、"))], ["委託先", esc(R.channels.consignWarehouses.join("、")) + `、伝票番号が ${esc(R.channels.consignNumberPrefix.join("・"))} で始まるもの`], ["同じ商品として合算する品番", R.skuMerge.map((x) => esc(x.note)).join("、")]]);
    const nf = Object.entries(R.nameFixes).filter(([k]) => k[0] !== "_");
    h += `<details><summary>Zort の名前の誤りの対応表 (${nf.length})</summary>${tb(["品番", "正しい名前"], nf.map(([k, v]) => [esc(k), esc(typeof v === "string" ? v : JSON.stringify(v))]))}</details></section>`;
    return h;
  }

  function render() {
    document.documentElement.lang = lang;
    $("#title").textContent = t("title"); document.title = t("title");
    $("#tabs").innerHTML = [["plan", "tabPlan"], ["arrivals", "tabArrivals"], ["rules", "tabRules"]].map(([k, l]) => `<button class="${S.tab === k ? "on" : ""}" data-act="tab" data-id="${k}">${esc(t(l))}</button>`).join("");
    $("#lang").innerHTML = [["ja", "日本語"], ["en", "English"], ["th", "ไทย"]].map(([k, l]) => `<button class="${lang === k ? "on" : ""}" data-act="lang" data-id="${k}">${l}</button>`).join("");
    if (!S.rules) { $("#app").innerHTML = S.error ? `<div class="banner bad">${esc(S.error)}</div>` : ""; return; }
    const y = window.scrollY, open = [...document.querySelectorAll("#app details")].map((d) => d.open), sc = [...document.querySelectorAll("#app .scroll")].map((d) => [d.scrollTop, d.scrollLeft]);
    const key = `${S.tab}|${S.store}`;
    $("#app").innerHTML = S.tab === "rules" ? rulesView() : S.tab === "arrivals" ? arrivalsView() : planView();
    if (render.key === key) { document.querySelectorAll("#app details").forEach((d, i) => { if (open[i] != null) d.open = open[i]; }); document.querySelectorAll("#app .scroll").forEach((d, i) => { if (sc[i]) { d.scrollTop = sc[i][0]; d.scrollLeft = sc[i][1]; } }); window.scrollTo(0, y); }
    render.key = key;
    document.querySelectorAll("#app .scroll thead").forEach((th) => th.closest("table").style.setProperty("--head", th.offsetHeight + "px"));
  }

  // ---- 手直し ----
  function editDialog(id, row, qty) {
    const dlg = $("#dlg");
    dlg.innerHTML = `<h3>${esc(t("editTitle"))}</h3><p class="note">${esc(`${row.model} / ${row.color} / ${row.size}`)}<br>${row.auto} → <b>${qty}</b> (Office stock ${row.office})</p>
      <label>${esc(t("editReason"))}</label><textarea id="dReason" rows="3"></textarea><label>${esc(t("editBy"))}</label><input id="dBy" value="${esc(localStorage.getItem(LS.by) || "")}">
      <div class="row"><span class="sp"></span><button class="plain" id="dCancel">${esc(t("cancel"))}</button><button class="primary" id="dSave">${esc(t("save"))}</button></div>`;
    dlg.showModal();
    $("#dCancel").onclick = () => { dlg.close(); render(); };
    $("#dSave").onclick = async () => {
      const by = $("#dBy").value.trim(); localStorage.setItem(LS.by, by);
      dlg.close();
      await saveShared({ type: "edit", store: id, refillDate: S.result.stores[id].refillDate, sku: row.sku, qty, auto: row.auto, reason: $("#dReason").value.trim(), by });
      compute(); render();
    };
  }

  // ---- Excel (1 枚目 = 指示書、2 枚目以降 = 確認用の表) ----
  async function excel(id) {
    const st = S.result.stores[id], wb = new ExcelJS.Workbook(), ymd = st.refillDate.replace(/-/g, "");
    const sheet = (name, cols, rows, title) => {
      const ws = wb.addWorksheet(name);
      for (const line of title || []) ws.addRow([line]).font = { bold: true, size: 12 };
      if (title) ws.addRow([]);
      const head = ws.addRow(cols.map((c) => c.h));
      head.font = { bold: true }; head.alignment = { wrapText: true, vertical: "bottom" };
      head.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE9EDF0" } }; c.border = { bottom: { style: "thin" } }; });
      ws.addRow(totalOf(cols, rows).map((v, i) => (cols[i].n && cols[i].dec && v !== "" ? +Number(v).toFixed(cols[i].dec) : v))).font = { bold: true };
      for (const r of rows) ws.addRow(cols.map((c) => { const v = c.v(r); return c.n ? (v == null || v === "" || !isFinite(v) ? null : c.dec ? +Number(v).toFixed(c.dec) : Number.isInteger(v) ? v : +Number(v).toFixed(1)) : v == null ? "" : v; }));
      ws.columns.forEach((col, i) => { col.width = cols[i] ? cols[i].w || 12 : 12; });
      ws.views = [{ state: "frozen", ySplit: (title ? title.length + 1 : 0) + 2 }];
      return ws;
    };
    const ins = instrRows(st), accs = [...new Set(ins.map((r) => `${r.acc}: ${r.from}`))].join(" / ");
    sheet("Instruction", instrCols, ins, [`${st.name} Refill Instruction`, `Refill date: ${st.refillDate}   From: ${accs || "Office"}   To: ${st.name}`, `Total: ${st.totals.qty} pcs / ${st.totals.lines} lines   Made: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`]);
    sheet("Refill list", refillCols(id, st), st.lines);
    if (st.returns.length) sheet("Returns", returnCols, st.returns);
    sheet("All items", refillCols(id, st), st.rows.filter((r) => !r.excluded));
    sheet("Not refilled", excludedCols, st.excluded);
    sheet("No office stock", noOfficeCols, st.noOffice);
    if (st.allocation.length) sheet("Scarce allocation", allocCols, allocRows(id, st));
    if (st.special.length) sheet("Special periods", specialCols, st.special);
    const ck = wb.addWorksheet("Checks");
    ck.addRow(["Result", "Check", "Detail"]).font = { bold: true };
    for (const c of checksOf(id)) ck.addRow([c.ok ? "OK" : "CHECK", c.label, c.text]);
    for (const c of globalChecks()) ck.addRow(["NOTE", c.text, ""]);
    ck.columns.forEach((c, i) => { c.width = [10, 44, 90][i]; });
    const buf = await wb.xlsx.writeBuffer(), a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    a.download = `${st.name.replace(/\s+/g, "")}_Refill_Plan_${ymd}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---- 承認 → 移動伝票 → LINE ----
  async function approve(id) {
    const st = S.result.stores[id];
    if (!st.totals.qty || approvalOf(id)) return;
    if (!confirm(t("approveConfirm", { store: st.name, qty: st.totals.qty, lines: st.totals.lines }))) return;
    S.working = "…"; render();
    const lines = instrRows(st).map((l) => ({ acc: l.acc, from: l.from, code: l.code, name: S.data.names[l.code] || `${l.model} ${l.color} ${l.size}`, model: l.model, color: l.color, size: l.size, qty: l.qty }));
    const body = { type: "approve", store: id, storeName: st.name, refillDate: st.refillDate, by: S.rules.approval.by, totals: st.totals, lines };
    let ap = { id: `${id}|${st.refillDate}|${new Date().toISOString()}`, ...body, at: new Date().toISOString(), dn: [], notify: null };
    try {
      if (S.shared.configured) ap = (await api("api/state", body)).approval;
      S.shared.approvals.unshift(ap);
      const patch = {};
      try { const j = await api("api/dn", { store: id, refillDate: st.refillDate, approvalId: ap.id, lines }); patch.dn = j.results || []; if (j.error) patch.dnError = j.error; } catch (e) { patch.dnError = e.message; }
      const made = (patch.dn || []).filter((x) => x.ok && !x.dryRun).map((x) => x.number);
      try { patch.notify = await api("api/notify", { store: id, storeName: st.name, refillDate: st.refillDate, total: st.totals.qty, lines: st.totals.lines, dn: made, url: location.origin + location.pathname }); } catch (e) { patch.notify = { configured: true, ok: false, error: e.message }; }
      Object.assign(ap, patch);
      if (S.shared.configured) { try { await api("api/state", { type: "approval-update", id: ap.id, patch }); } catch (_) {} }
      saveLocal();
    } catch (e) { S.error = String(e.message || e); }
    S.working = null; render();
  }

  // ---- 操作 ----
  document.addEventListener("click", async (ev) => {
    const el = ev.target.closest("[data-act]"); if (!el) return;
    const a = el.dataset.act, id = el.dataset.id;
    if (a === "tab") { S.tab = id; render(); }
    else if (a === "lang") { lang = id; localStorage.setItem(LS.lang, id); render(); }
    else if (a === "make") make();
    else if (a === "store") { S.store = id; render(); }
    else if (a === "excel") excel(S.store);
    else if (a === "approve") approve(S.store);
    else if (a === "force") { await saveShared({ type: "force", store: S.store, refillDate: S.result.stores[S.store].refillDate, value: el.dataset.v || null }); compute(); render(); }
    else if (a === "reset") { const st = S.result.stores[S.store]; await saveShared({ type: "edit", store: S.store, refillDate: st.refillDate, sku: el.dataset.sku, qty: null }); compute(); render(); }
  });
  document.addEventListener("change", async (ev) => {
    const el = ev.target.closest("[data-act]"); if (!el) return;
    const a = el.dataset.act;
    if (a === "pick") { if (el.checked) S.selected.add(el.dataset.id); else S.selected.delete(el.dataset.id); if (S.result) compute(); render(); }
    else if (a === "showAll") { S.showAll = el.checked; render(); }
    else if (a === "qty") {
      const row = S.result.stores[S.store].rows.find((r) => r.sku === el.dataset.sku), q = Math.max(0, Math.min(Math.round(Number(el.value) || 0), row.office));
      if (q === row.qty) { render(); return; }
      editDialog(S.store, row, q);
    } else if (a === "arrival") { await saveShared({ type: "arrival", po: el.dataset.po, date: el.value || null }); compute(); render(); }
  });

  (async () => {
    render();
    try {
      S.rules = await api("api/rules");
      await loadShared();
      // 今日が補充日、または締め切りが近い店を最初から選んでおく
      const td = today(), within = S.rules.notify.preselectWithinDays;
      for (const id of S.rules.storeOrder) { const st = S.rules.stores[id], d = refillDate(id), dl = Refill.deadlineOf(st, d, S.rules); if (Refill.dnum(dl.date) - Refill.dnum(td) <= within * 86400000) S.selected.add(id); }
    } catch (e) { S.error = String(e.message || e); }
    render();
  })();
})();
