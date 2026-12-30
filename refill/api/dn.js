// 承認された補充内容から Zort に移動伝票 (Delivery Note) を作る API  —  Vercel Function
//   GET  /api/dn?check=1 → { configured, accounts: [ { account, warehouses: { 名前: コード } } ] }  (伝票は作らない。倉庫コードの確認用)
//   POST /api/dn { store, refillDate, approvalId, lines: [ { acc, from, code, qty } ], dryRun }
//        → { results: [ { account, number, from, to, items, qty, ok, id | error } ] }
// Zort Open API v4 の Transfer/AddTransfer を使う (status は Pending。補充元 = オフィス、補充先 = その店)。
// 会社 (Zort のアカウント) ごとに 1 枚。uniquenumber に承認の ID を入れ、同じ承認で 2 回作らないようにする。
// REFILL_DN_ENABLED=1 のときだけ本当に作る。それ以外は dryRun (作る内容だけ返す) になる。
const rules = require("../refill_rules.json");
const BASE = process.env.ZORT_BASE_URL || "https://open-api.zortout.com/v4";

function accounts() {
  return String(process.env.ZORT_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean).map((name) => {
    const k = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
    return { name, storename: process.env[`ZORT_${k}_STORENAME`], apikey: process.env[`ZORT_${k}_APIKEY`], apisecret: process.env[`ZORT_${k}_APISECRET`] };
  }).filter((a) => a.storename && a.apikey && a.apisecret);
}
async function call(acc, path, params = {}, body) {
  const url = new URL(`${BASE}/${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, String(v)));
  const r = await fetch(url, { method: body ? "POST" : "GET", headers: { storename: acc.storename, apikey: acc.apikey, apisecret: acc.apisecret, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${acc.name} ${path}: HTTP ${r.status}`);
  const j = await r.json();
  const code = j && (j.resCode || (j.res && j.res.resCode));
  if (code && String(code) !== "200") throw new Error(`${acc.name} ${path}: ${code} ${j.resDesc || (j.res && j.res.resDesc) || ""}`);
  return j;
}
const whCodes = async (acc) => Object.fromEntries(((await call(acc, "Warehouse/GetWarehouses")).list || []).map((w) => [String(w.name || "").trim(), String(w.code ?? w.id)]));
async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  let s = "";
  for await (const c of req) s += c;
  return JSON.parse(s || "{}");
}
// 承認の記録 (api/state.js が Upstash に保存したもの) を ID で探す
async function approvalOf(id) {
  const env = (suf) => process.env[suf] || process.env[Object.keys(process.env).find((k) => k.endsWith(`_${suf}`) && process.env[k]) || ""];
  const url = env("KV_REST_API_URL") || env("UPSTASH_REDIS_REST_URL"), token = env("KV_REST_API_TOKEN") || env("UPSTASH_REDIS_REST_TOKEN");
  if (!url || !token || !id) return null;
  const r = await fetch(`${url.replace(/\/$/, "")}/pipeline`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify([["LRANGE", "refill:v1:approvals", 0, 199]]) });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  for (const x of ((await r.json())[0] || {}).result || []) { try { const a = JSON.parse(x); if (a.id === id) return a; } catch (_) {} }
  return null;
}
// 伝票番号: <店の頭文字>-<年月><連番 3 桁> (例 KV-202612004)。その月の同じ頭の伝票の最大の番号 + 1
async function nextNumber(acc, prefix, date) {
  const ym = date.slice(0, 4) + date.slice(5, 7);
  let max = 0;
  for (let page = 1; page <= 20; page++) {
    const j = await call(acc, "Transfer/GetTransfers", { page, limit: 500, createdafter: `${date.slice(0, 7)}-01`, transferdateafter: `${date.slice(0, 7)}-01` });
    const list = j.list || [];
    for (const t of list) { const m = new RegExp(`^${prefix}-?${ym}(\\d{3})$`).exec(String(t.number || "")); if (m) max = Math.max(max, +m[1]); }
    if (list.length < 500) break;
  }
  return `${prefix}-${ym}${String(max + 1).padStart(3, "0")}`;
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const accs = accounts();
  if (!accs.length) return res.status(503).json({ configured: false, error: "Zort is not configured" });
  try {
    if (req.method !== "POST") {
      const out = [];
      for (const acc of accs) out.push({ account: acc.name, warehouses: await whCodes(acc) });
      return res.status(200).json({ configured: true, enabled: process.env.REFILL_DN_ENABLED === "1", accounts: out });
    }
    const b = await readBody(req), st = rules.stores[b.store];
    if (!st || !/^\d{4}-\d{2}-\d{2}$/.test(String(b.refillDate || ""))) return res.status(400).json({ error: "store and refillDate are required" });
    let dry = b.dryRun || process.env.REFILL_DN_ENABLED !== "1", lines = b.lines || [];
    if (!dry) {
      // 本当に作るのは、保存済みの承認の内容だけ (この API を直接呼んでも、承認の記録にない内容では伝票を作らない)
      const ap = await approvalOf(b.approvalId);
      if (!ap || ap.store !== b.store || ap.refillDate !== b.refillDate) return res.status(409).json({ error: "approval record not found: Delivery Note was not created" });
      if ((ap.dn || []).some((x) => x.ok && !x.dryRun)) return res.status(409).json({ error: "Delivery Note already created for this approval", results: ap.dn });
      lines = ap.lines || [];
    }
    const byAcc = {};
    for (const l of lines) { const q = Math.round(Number(l.qty) || 0); if (q > 0 && l.code && l.acc) (byAcc[l.acc] = byAcc[l.acc] || []).push({ sku: String(l.code), name: String(l.name || ""), number: q }); }
    const results = [];
    for (const [name, list] of Object.entries(byAcc)) {
      const acc = accs.find((a) => a.name.toUpperCase() === name.toUpperCase());
      const r = { account: name, from: rules.office.dnFrom[name], to: (st.dn || {})[name], items: list.length, qty: list.reduce((a, x) => a + x.number, 0), dryRun: dry };
      results.push(r);
      try {
        if (!acc) throw new Error(`Zort account ${name} is not configured`);
        if (!r.from || !r.to) throw new Error(`No warehouse for ${st.name} in the ${name} account (no cross-company refill)`);
        const codes = await whCodes(acc);
        if (!codes[r.from] || !codes[r.to]) throw new Error(`Warehouse not found in Zort: ${!codes[r.from] ? r.from : r.to}`);
        r.number = await nextNumber(acc, st.dnPrefix[0], b.refillDate);
        const payload = { number: r.number, status: "Pending", transferdate: b.refillDate, fromwarehousecode: codes[r.from], towarehousecode: codes[r.to], description: `Refill ${st.name} ${b.refillDate} (refill planner)`, reference: String(b.approvalId || "").slice(0, 80), list };
        if (dry) { r.ok = true; r.payload = payload; continue; }
        const j = await call(acc, "Transfer/AddTransfer", { uniquenumber: `refill-${b.store}-${b.refillDate}-${name}-${String(b.approvalId || "").slice(-24)}` }, payload);
        r.ok = true; r.id = j.detail && j.detail.id;
      } catch (e) { r.ok = false; r.error = String(e.message || e).slice(0, 200); }
    }
    res.status(200).json({ dryRun: dry, results });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e).slice(0, 200) });
  }
};
