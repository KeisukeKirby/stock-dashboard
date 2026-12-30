// stock-dashboard が持っているデータを読む API  —  Vercel Function
//   GET /api/source?f=consign  → public/consign.json (Siam Discovery・Central CL の在庫 = 棚卸し + 納品 − 売上報告)
//   GET /api/source?f=po       → public/outstanding_po.json (発注済み・未入荷)
//   GET /api/source?f=dept     → { sales: [ { store: "sd"|"cl", d, sku, q } ], sources, precise }
//        Siam Discovery・Central CL の販売。Google ドライブの売上記録 (Sales Record) を読む許可がまだないあいだは、
//        stock-dashboard の集計 (月平均・月別・毎日の売上報告) から作る。月別しかない月は、その月の 15 日の販売として入れる。
// 読む先は refill_rules.json の sources (環境変数 STOCK_DASHBOARD_URL / STOCK_DASHBOARD_RAW で上書きできる)。
const rules = require("../refill_rules.json");
const SRC = rules.sources || {};
const SITE = (process.env.STOCK_DASHBOARD_URL || SRC.stockDashboard || "").replace(/\/$/, "");
const RAW = (process.env.STOCK_DASHBOARD_RAW || SRC.stockDashboardRaw || "").replace(/\/$/, "");
const LIST = process.env.STOCK_DASHBOARD_LIST || SRC.stockDashboardList || "";

const get = async (url, opt) => {
  const r = await fetch(url, { headers: { "User-Agent": "refill-planner" }, ...(opt || {}) });
  if (!r.ok) throw new Error(`${url.replace(/^https?:\/\//, "").slice(0, 80)}: HTTP ${r.status}`);
  return r.json();
};
const storeId = (name) => Object.keys(rules.stores).find((id) => rules.stores[id].consign === name || rules.stores[id].name === name);
const monthsBetween = (from, to) => { const out = []; let [y, m] = from.split("-").map(Number); while (`${y}-${String(m).padStart(2, "0")}` <= to) { out.push(`${y}-${String(m).padStart(2, "0")}`); if (++m > 12) { m = 1; y++; } } return out; };

async function dept() {
  const sales = [], sources = [], warn = [];
  const push = (store, d, sku, q) => { if (store && sku && q) sales.push({ store, d, sku, q: Math.round(q * 1000) / 1000 }); };
  const covered = {}; // 店 → 靴の販売が入っている月
  // 1) VFF の靴: 月平均 × 月数 を月ごとに均等に置く
  try {
    const j = await get(`${RAW}/data/sales_rate.json`);
    for (const [name, months] of Object.entries(j.months || {})) {
      const id = storeId(name);
      if (!id || !rules.stores[id].consign) continue;
      covered[id] = new Set(months);
      for (const [sku, by] of Object.entries(j.rate || {})) if (by[name]) for (const ym of months) push(id, `${ym}-15`, sku, by[name]);
    }
    sources.push(`sales_rate.json (${j.generatedAt}): monthly average of VFF shoes`);
  } catch (e) { warn.push(String(e.message)); }
  // 2) 靴以外 (靴下・Oleno・Coolcore): 期間の合計を月ごとに均等に置く
  try {
    const j = await get(`${SITE}/dept_sales.json`);
    for (const [name, s] of Object.entries(j.stores || {})) {
      const id = storeId(name), months = monthsBetween(s.from, s.to);
      if (!id) continue;
      for (const [sku, q] of Object.entries(s.sales || {})) for (const ym of months) push(id, `${ym}-15`, sku, q / months.length);
      sources.push(`dept_sales.json ${name} ${s.from}..${s.to}: socks, Oleno, Coolcore`);
    }
  } catch (e) { warn.push(String(e.message)); }
  // 3) 毎日の売上報告 (data/store_sales・data/store_counts)
  for (const dir of ["store_sales", "store_counts"]) {
    try {
      const list = LIST ? await get(`${LIST}/data/${dir}`) : [];
      for (const f of list.filter((x) => /\.json$/.test(x.name))) {
        const j = await get(`${RAW}/data/${dir}/${f.name}`), id = storeId(j.store);
        for (const s of j.sales || []) if (s.date && s.sku) push(id, s.date, s.sku, s.qty);
        if ((j.sales || []).length) sources.push(`${dir}/${f.name}: daily sales reports (${j.sales.length} lines)`);
      }
    } catch (e) { warn.push(String(e.message)); }
  }
  return { sales, sources, warn, precise: false, at: new Date().toISOString() };
}

module.exports = async (req, res) => {
  const f = new URL(req.url || "/", "http://x").searchParams.get("f");
  try {
    if (f === "consign") { res.setHeader("Cache-Control", "s-maxage=300"); return res.status(200).json(await get(`${SITE}/consign.json`)); }
    if (f === "po") { res.setHeader("Cache-Control", "s-maxage=300"); return res.status(200).json(await get(`${SITE}/outstanding_po.json`)); }
    if (f === "dept") { res.setHeader("Cache-Control", "s-maxage=600"); return res.status(200).json(await dept()); }
    return res.status(400).json({ error: "f=consign|po|dept" });
  } catch (e) {
    return res.status(502).json({ error: String(e.message || e).slice(0, 200) });
  }
};
