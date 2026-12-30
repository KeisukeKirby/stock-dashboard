// 受注の一覧を 1 か月分だけ返す: GET /api/orders?ym=YYYY-MM
//   → { ym, orders: [{ account, number, channel, warehouse, status, orderdate, created, items: [{ sku, name, qty }] }], at }
// 顧客情報は返さない。Voided も返す (除くかどうかは refill_rules.json の設定でエンジンが決める)。
// 60 秒以内に結果を出すための工夫:
//   - 1 回の呼び出しは 1 か月分だけ。2 つのアカウントは並行して読む
//   - 終わった月は Vercel の CDN に置く (1 時間は同じものを返し、その後 7 日間は古いものをすぐ返しつつ裏で取り直す)
//     今月分は毎回 Zort から取り直す
const BASE = "https://open-api.zortout.com/v4";
const PAGE = 500;

function accounts() {
  return String(process.env.ZORT_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean).map((name) => {
    const k = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
    return { name, storename: process.env[`ZORT_${k}_STORENAME`], apikey: process.env[`ZORT_${k}_APIKEY`], apisecret: process.env[`ZORT_${k}_APISECRET`] };
  }).filter((a) => a.storename && a.apikey && a.apisecret);
}
async function call(acc, path, params = {}) {
  const url = new URL(`${BASE}/${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, String(v)));
  const r = await fetch(url, { headers: { storename: acc.storename, apikey: acc.apikey, apisecret: acc.apisecret } });
  if (!r.ok) throw new Error(`${acc.name} ${path}: HTTP ${r.status}`);
  const j = await r.json();
  const code = j && j.res && String(j.res.resCode);
  if (code && code !== "200") throw new Error(`${acc.name} ${path}: ${code} ${j.res.resDesc || ""}`);
  return j;
}
const pick = (o, ...ks) => { for (const k of ks) if (o && o[k] != null && o[k] !== "") return o[k]; return undefined; };

async function monthOf(acc, ym) {
  const [y, m] = ym.split("-").map(Number);
  const from = `${ym}-01`, to = `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  const [wh, first] = await Promise.all([
    call(acc, "Warehouse/GetWarehouses").then((j) => Object.fromEntries((j.list || []).map((w) => [String(w.code ?? w.id), String(w.name || w.code || "").trim()]))),
    call(acc, "Order/GetOrders", { page: 1, limit: PAGE, orderdateafter: from, orderdatebefore: to }),
  ]);
  const raw = [...(first.list || [])];
  for (let page = 2, last = (first.list || []).length; last >= PAGE && page <= 200; page++) {
    const j = await call(acc, "Order/GetOrders", { page, limit: PAGE, orderdateafter: from, orderdatebefore: to });
    last = (j.list || []).length;
    raw.push(...(j.list || []));
  }
  const out = [];
  for (const o of raw) {
    const date = String(pick(o, "orderdate", "orderDate", "createdatetime") || "").slice(0, 10);
    if (!date || date < from || date > to) continue;
    out.push({
      account: acc.name, number: pick(o, "number"), channel: String(pick(o, "saleschannel", "salesChannel") || ""),
      warehouse: String(wh[String(pick(o, "warehousecode", "warehouseCode"))] || pick(o, "warehousename", "warehouse") || ""),
      status: pick(o, "status"), orderdate: pick(o, "orderdate"), created: pick(o, "createdatetime"),
      items: (o.list || o.items || []).map((it) => ({ sku: String(pick(it, "sku") || "").trim(), name: String(pick(it, "name") || ""), qty: Number(pick(it, "number", "quantity", "qty") || 0) })),
    });
  }
  return out;
}

module.exports = async (req, res) => {
  const ym = String(new URL(req.url, "http://x").searchParams.get("ym") || "");
  res.setHeader("Cache-Control", "no-store");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) return res.status(400).json({ error: "ym=YYYY-MM" });
  const accs = accounts();
  if (!accs.length) return res.status(503).json({ configured: false, error: "Zort keys are not set" });
  try {
    const parts = await Promise.all(accs.map((a) => monthOf(a, ym)));
    const nowYm = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 7); // タイ時間
    if (ym < nowYm) res.setHeader("Cache-Control", "public, max-age=0, s-maxage=3600, stale-while-revalidate=604800");
    res.status(200).json({ ym, orders: parts.flat(), at: new Date().toISOString() });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
};
