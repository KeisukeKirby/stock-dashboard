// VFF の靴以外 (Vivo・VFF の靴下・Barefoot Japan・Oleno・Coolcore (CC・CP)・Tabi (MTB)) の販売足数を Zort の受注から数える API  —  Vercel Function
//
//   GET /api/zort-sales            → { from, to, months, sales: { 品番: 足数 }, at }   (2026-01 から今月まで)
//   GET /api/zort-sales?orders=1&from=&to=&ch= → 受注の一覧 (日時つき・顧客情報なし)
//   GET /api/zort-sales?probe=1    → 受注データの形の確認用 (項目名・件数だけ。顧客情報は返さない)
//
// 拠点の決まりは VFF の月平均販売 (scripts/sales_rate.py) と同じ: Online・Event・K Village・Central LP・Paradise Park の販売だけ数える。
// 月ごとの集計を Upstash に保存する (過去の月は 1 回だけ数える。今月は 6 時間ごとに数え直す)。
// 1 回の呼び出しで数える月は時間の許す分だけ。残りは次の呼び出しで続ける (partial: true)。

const BASE = process.env.ZORT_BASE_URL || "https://open-api.zortout.com/v4";
const START = "2026-01";
const CODE = /^(VV|BFJ|OLN|CC|CP|MTB)\d/;
const ONLINE_CHANNELS = new Set(["Shopee", "Shopee VFF", "Shopee BFI", "Lazada", "Facebook", "LINE", "Instagram", "Website", "barefootinc"]);
const STORE_WH = new Set(["Kvillage", "Coollabo Cen LP 3F", "Paradise Park"]);
const EVENT_WH = new Set(["Event 1", "Event 2", "CART Central LP"]);
const PAGE = 500;
const KEY = (ym) => `zortsales:v3:${ym}`; // v2: Coolcore の CP を追加 / v3: Tabi (MTB) を追加
const CUR_MAX_AGE = 6 * 3600 * 1000;
const BUDGET_MS = 45 * 1000;

const envBySuffix = (...suffixes) => {
  for (const suf of suffixes) {
    if (process.env[suf]) return process.env[suf];
    const key = Object.keys(process.env).find((k) => k.endsWith(`_${suf}`) && process.env[k]);
    if (key) return process.env[key];
  }
  return undefined;
};
const KV_URL = envBySuffix("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "REST_API_URL");
const KV_TOKEN = envBySuffix("KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN", "REST_API_TOKEN");
async function kv(commands) {
  const r = await fetch(`${KV_URL.replace(/\/$/, "")}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KV_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  const out = await r.json();
  const err = out.find((x) => x && x.error);
  if (err) throw new Error(err.error);
  return out.map((x) => x.result);
}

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
const monthRange = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [`${ym}-01`, `${ym}-${String(last).padStart(2, "0")}`];
};
const monthsUntilNow = () => {
  const out = [];
  const now = new Date(Date.now() + 7 * 3600 * 1000); // タイ時間
  let [y, m] = START.split("-").map(Number);
  while (y < now.getUTCFullYear() || (y === now.getUTCFullYear() && m <= now.getUTCMonth() + 1)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
};

async function warehouseNames(acc) {
  const j = await call(acc, "Warehouse/GetWarehouses");
  return Object.fromEntries((j.list || []).map((w) => [String(w.code ?? w.id), String(w.name || w.code || "").trim()]));
}

// 1 アカウント・1 か月分の受注を全部読む
async function ordersOf(acc, ym) {
  const [from, to] = monthRange(ym);
  const out = [];
  for (let page = 1; page <= 200; page++) {
    const j = await call(acc, "Order/GetOrders", { page, limit: PAGE, orderdateafter: from, orderdatebefore: to });
    const list = j.list || [];
    out.push(...list);
    if (list.length < PAGE) break;
  }
  return out;
}

function countMonth(orders, whName, ym, sales) {
  for (const o of orders) {
    const status = String(pick(o, "status") || "");
    if (/void|cancel/i.test(status)) continue;
    const date = String(pick(o, "orderdate", "orderDate", "createdatetime") || "");
    if (date && !date.startsWith(ym)) continue; // 日付の絞り込みが効かなかったときのため
    const ch = String(pick(o, "saleschannel", "salesChannel") || "");
    const no = String(pick(o, "number", "ordernumber") || "");
    const whc = pick(o, "warehousecode", "warehouseCode");
    const wh = String(whName[String(whc)] || pick(o, "warehousename", "warehouse") || "");
    const ok = ONLINE_CHANNELS.has(ch) || (!ch && no.startsWith("TX")) || wh === "Online" || EVENT_WH.has(wh) || STORE_WH.has(wh);
    if (!ok) continue;
    for (const it of o.list || o.items || []) {
      const sku = String(pick(it, "sku") || "").trim();
      const name = String(pick(it, "name") || "");
      if (!(CODE.test(sku) || (sku.startsWith("VFF") && /socks?\b/i.test(name)))) continue;
      sales[sku] = (sales[sku] || 0) + Number(pick(it, "number", "quantity", "qty") || 0);
    }
  }
}

async function buildMonth(accs, ym) {
  const sales = {};
  for (const acc of accs) {
    const [names, orders] = await Promise.all([warehouseNames(acc), ordersOf(acc, ym)]);
    countMonth(orders, names, ym, sales);
  }
  return { sales, at: new Date().toISOString() };
}

async function probe(res, accs) {
  const out = [];
  for (const acc of accs) {
    const j = await call(acc, "Order/GetOrders", { page: 1, limit: 20, orderdateafter: "2026-01-01", orderdatebefore: "2026-01-31" });
    const list = j.list || [];
    const o = list[0] || {};
    out.push({
      account: acc.name, count: j.count ?? null, got: list.length,
      orderKeys: Object.keys(o), itemKeys: Object.keys((o.list || o.items || [])[0] || {}),
      dates: list.map((x) => pick(x, "orderdate", "orderDate")).slice(0, 20),
      statuses: [...new Set(list.map((x) => x.status))], channels: [...new Set(list.map((x) => x.saleschannel))],
      warehouses: [...new Set(list.map((x) => x.warehousecode))],
    });
  }
  res.status(200).json(out);
}

// 拠点別の確認用: GET /api/zort-sales?byloc=1&sku=VV0001&ym=2026-03
//   → 1 か月分の受注から、品番が sku で始まる商品の販売を アカウント・倉庫・販売チャネル・品番 ごとに数える
//     (拠点の絞り込みはしない。取消の受注は除く。返すのは注文日と数量だけで、顧客情報は返さない)
async function byLocation(res, accs, url) {
  const sku = String(url.searchParams.get("sku") || "").toUpperCase();
  const ym = String(url.searchParams.get("ym") || "");
  if (!/^[A-Z]{2,4}\d{1,6}$/.test(sku) || !/^\d{4}-\d{2}$/.test(ym)) return res.status(400).json({ error: "sku=VV0001&ym=YYYY-MM" });
  const rows = {};
  for (const acc of accs) {
    const [whName, orders] = await Promise.all([warehouseNames(acc), ordersOf(acc, ym)]);
    for (const o of orders) {
      if (/void|cancel/i.test(String(pick(o, "status") || ""))) continue;
      const date = String(pick(o, "orderdate", "orderDate", "createdatetime") || "").slice(0, 10);
      if (date && !date.startsWith(ym)) continue;
      const ch = String(pick(o, "saleschannel", "salesChannel") || "");
      const whc = pick(o, "warehousecode", "warehouseCode");
      const wh = String(whName[String(whc)] || pick(o, "warehousename", "warehouse") || "");
      for (const it of o.list || o.items || []) {
        const code = String(pick(it, "sku") || "").trim();
        if (!code.toUpperCase().startsWith(sku)) continue;
        const q = Number(pick(it, "number", "quantity", "qty") || 0);
        const k = [acc.name, wh, ch, code].join("\t");
        const r = (rows[k] = rows[k] || { account: acc.name, warehouse: wh, channel: ch, sku: code, name: String(pick(it, "name") || ""), qty: 0, dates: [] });
        r.qty += q;
        r.dates.push(date);
      }
    }
  }
  res.status(200).json({ sku, ym, rows: Object.values(rows), at: new Date().toISOString() });
}

// 拠点の売上金額の確認用: GET /api/zort-sales?amount=1&wh=Kvillage&ym=2026-03 (&to=2026-12-16 でその日までに絞る)
//   → 1 か月分の受注のうち、倉庫名が wh と同じものについて、受注と明細の数値項目をそれぞれ合計して返す
//     (全明細 / VFF の靴の明細 (VFF00xx で靴下以外) / Vivo (VV) の明細 の 3 つ。ID・電話番号などの項目は除く。顧客情報は返さない)
const SKIP_KEY = /id$|code|phone|tel|zip|post|tax|number$|no$/i;
const addNums = (sum, o) => {
  for (const [k, v] of Object.entries(o || {})) {
    if (SKIP_KEY.test(k) && k !== "number") continue;
    const n = typeof v === "number" ? v : (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : NaN);
    if (Number.isFinite(n)) sum[k] = (sum[k] || 0) + n;
  }
};
const isVffShoe = (sku, name) => /^VFF\d/i.test(sku) && !/^VFF00(16|27|28|29)/i.test(sku) && !/socks?\b/i.test(name);
async function amountOf(res, accs, url) {
  const wh = String(url.searchParams.get("wh") || "Kvillage");
  const ym = String(url.searchParams.get("ym") || "");
  const to = String(url.searchParams.get("to") || "");
  if (!/^\d{4}-\d{2}$/.test(ym)) return res.status(400).json({ error: "ym=YYYY-MM" });
  const out = { wh, ym, to: to || null, orders: 0, orderSums: {}, allItems: {}, vffShoeItems: {}, vffPairs: 0, vivoItems: {}, vivoPairs: 0, orderKeys: null, itemKeys: null, statuses: {} };
  for (const acc of accs) {
    const [whName, orders] = await Promise.all([warehouseNames(acc), ordersOf(acc, ym)]);
    for (const o of orders) {
      const status = String(pick(o, "status") || "");
      if (/void|cancel/i.test(status)) continue;
      const date = String(pick(o, "orderdate", "orderDate", "createdatetime") || "").slice(0, 10);
      if (date && !date.startsWith(ym)) continue;
      if (to && date && date > to) continue;
      const whc = pick(o, "warehousecode", "warehouseCode");
      if (String(whName[String(whc)] || pick(o, "warehousename", "warehouse") || "") !== wh) continue;
      out.orders++;
      out.statuses[status] = (out.statuses[status] || 0) + 1;
      if (!out.orderKeys) out.orderKeys = Object.keys(o);
      const { list, items, ...head } = o;
      addNums(out.orderSums, head);
      for (const it of o.list || o.items || []) {
        if (!out.itemKeys) out.itemKeys = Object.keys(it);
        addNums(out.allItems, it);
        const sku = String(pick(it, "sku") || "").trim();
        if (isVffShoe(sku, String(pick(it, "name") || ""))) {
          addNums(out.vffShoeItems, it);
          out.vffPairs += Number(pick(it, "number", "quantity", "qty") || 0);
        }
        if (/^VV\d/i.test(sku)) {
          addNums(out.vivoItems, it);
          out.vivoPairs += Number(pick(it, "number", "quantity", "qty") || 0);
        }
      }
    }
  }
  res.status(200).json({ ...out, at: new Date().toISOString() });
}

// 期間の売上の集計用 (週報など): GET /api/zort-sales?range=1&from=2026-12-14&to=2026-12-20
//   → 期間の受注 (取消を除く) を アカウント・倉庫・販売チャネル ごとにまとめ、受注数・金額 (税込)・VAT と、
//     ブランド別 (VFF 靴 / VFF 靴下 / Vivo / BFJ / Oleno / Coolcore / Tabi / そのほか) の数量・金額・VAT、日別の金額を返す (顧客情報は返さない)
const brandOf = (sku, name) => {
  if (/^VFF00(16|27|28|29)/i.test(sku) || (/^VFF/i.test(sku) && /socks?\b/i.test(name))) return "VFF socks";
  if (/^VFF/i.test(sku)) return "VFF shoes";
  if (/^VV/i.test(sku)) return "Vivo";
  if (/^BFJ/i.test(sku)) return "BFJ";
  if (/^OLN/i.test(sku)) return "Oleno";
  if (/^(CC|CP)\d/i.test(sku)) return "Coolcore";
  if (/^MTB/i.test(sku)) return "Tabi";
  return "Other";
};
async function rangeOf(res, accs, url) {
  const from = String(url.searchParams.get("from") || ""), to = String(url.searchParams.get("to") || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return res.status(400).json({ error: "from=YYYY-MM-DD&to=YYYY-MM-DD" });
  const months = [];
  for (let [y, m] = from.slice(0, 7).split("-").map(Number); `${y}-${String(m).padStart(2, "0")}` <= to.slice(0, 7); m === 12 ? (y++, (m = 1)) : m++) months.push(`${y}-${String(m).padStart(2, "0")}`);
  if (months.length > 2) return res.status(400).json({ error: "up to 2 months" });
  const n = (v) => Number(v || 0);
  const groups = {};
  for (const acc of accs) {
    const whName = await warehouseNames(acc);
    for (const ym of months) {
      for (const o of await ordersOf(acc, ym)) {
        if (/void|cancel/i.test(String(pick(o, "status") || ""))) continue;
        const date = String(pick(o, "orderdate", "orderDate", "createdatetime") || "").slice(0, 10);
        if (!date || date < from || date > to) continue;
        const ch = String(pick(o, "saleschannel", "salesChannel") || "");
        const wh = String(whName[String(pick(o, "warehousecode", "warehouseCode"))] || pick(o, "warehousename", "warehouse") || "");
        const k = [acc.name, wh, ch].join("\t");
        const g = (groups[k] = groups[k] || { account: acc.name, warehouse: wh, channel: ch, orders: 0, amount: 0, vat: 0, byDate: {}, brands: {} });
        g.orders++; g.amount += n(o.amount); g.vat += n(o.vatamount);
        g.byDate[date] = (g.byDate[date] || 0) + n(o.amount);
        for (const it of o.list || o.items || []) {
          const sku = String(pick(it, "sku") || "").trim();
          const b = brandOf(sku, String(pick(it, "name") || ""));
          const x = (g.brands[b] = g.brands[b] || { qty: 0, total: 0, vat: 0 });
          x.qty += n(pick(it, "number", "quantity", "qty")); x.total += n(it.totalprice); x.vat += n(it.totalprice_vat);
        }
      }
    }
  }
  res.status(200).json({ from, to, groups: Object.values(groups), at: new Date().toISOString() });
}

// 倉庫間の移動 (Transfer) の確認用: GET /api/zort-sales?transfers=1&wh=central%20cl|chidlom|siam&from=2026-09-01&to=2026-12-31
//   → 各アカウントの Transfer の一覧から、移動元・移動先の倉庫名が wh (正規表現・大文字小文字を区別しない) に当たるものを返す
//     (伝票番号・日付・状態・移動元・移動先・品番と数量だけ。Zort の API の名前が分からないので、いくつか試して使えたものを返す)
async function transfers(res, accs, url) {
  const re = new RegExp(String(url.searchParams.get("wh") || "central ?cl|chidlom|siam"), "i");
  const from = String(url.searchParams.get("from") || "2026-09-01");
  const to = String(url.searchParams.get("to") || new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10));
  const PATHS = ["Transfer/GetTransfers", "Transfer/GetTransferList", "Inventory/GetTransfers", "Stock/GetTransfers"];
  const out = [];
  for (const acc of accs) {
    const r = { account: acc.name, tried: [], keys: null, docs: [] };
    out.push(r);
    let whName = {};
    try { whName = await warehouseNames(acc); } catch (_) {}
    const whOf = (o, ...ks) => { const v = pick(o, ...ks); return v == null ? "" : String(whName[String(v)] || v); };
    for (const path of PATHS) {
      let list = [];
      try {
        for (let page = 1; page <= 40; page++) {
          const j = await call(acc, path, { page, limit: PAGE, createdafter: from, createdbefore: to, transferdateafter: from, transferdatebefore: to });
          const l = j.list || [];
          list.push(...l);
          if (l.length < PAGE) break;
        }
      } catch (e) { r.tried.push(`${path}: ${e.message}`); continue; }
      r.tried.push(`${path}: OK ${list.length}`);
      if (list[0]) r.keys = Object.keys(list[0]);
      for (const o of list) {
        const src = whOf(o, "warehousename", "fromwarehousename", "sourcewarehousename", "warehousecode", "fromwarehousecode", "sourcewarehousecode", "fromwarehouse");
        const dst = whOf(o, "towarehousename", "destinationwarehousename", "targetwarehousename", "towarehousecode", "destinationwarehousecode", "targetwarehousecode", "towarehouse");
        if (!re.test(src) && !re.test(dst)) continue;
        const items = (o.list || o.items || o.detail || []).map((it) => ({ sku: String(pick(it, "sku") || ""), name: String(pick(it, "name") || ""), qty: Number(pick(it, "number", "quantity", "qty") || 0) }));
        r.docs.push({ number: pick(o, "number", "transferno", "code", "id"), date: String(pick(o, "transferdate", "date", "createdatetime", "createdate") || "").slice(0, 10), status: pick(o, "status"), from: src, to: dst, items, itemKeys: items.length ? null : Object.keys(o).filter((k) => Array.isArray(o[k])) });
      }
      break;
    }
  }
  res.status(200).json({ wh: re.source, from, to, accounts: out, at: new Date().toISOString() });
}

// 受注の一覧 (日時つき): GET /api/zort-sales?orders=1&from=YYYY-MM-DD&to=YYYY-MM-DD&ch=LINE|Shopee|Lazada[&sku=^VV]
//   → 販売チャネルが ch (正規表現) に当たる受注を 1 件ずつ返す (伝票番号・チャネル・倉庫・受注日時・作成日時・発送日・状態・品番と数量だけ。顧客情報は返さない)
async function orderList(res, accs, url) {
  const from = String(url.searchParams.get("from") || ""), to = String(url.searchParams.get("to") || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return res.status(400).json({ error: "from=YYYY-MM-DD&to=YYYY-MM-DD" });
  const re = new RegExp(String(url.searchParams.get("ch") || "LINE|Shopee|Lazada"), "i");
  const skuRe = url.searchParams.get("sku") ? new RegExp(String(url.searchParams.get("sku")), "i") : null; // 品番 (正規表現) を含む受注だけ
  const months = [];
  for (let [y, m] = from.slice(0, 7).split("-").map(Number); `${y}-${String(m).padStart(2, "0")}` <= to.slice(0, 7); m === 12 ? (y++, (m = 1)) : m++) months.push(`${y}-${String(m).padStart(2, "0")}`);
  if (months.length > 4) return res.status(400).json({ error: "up to 4 months" });
  const out = [];
  for (const acc of accs) {
    const whName = await warehouseNames(acc);
    for (const ym of months) {
      for (const o of await ordersOf(acc, ym)) {
        const date = String(pick(o, "orderdate", "orderDate", "createdatetime") || "").slice(0, 10);
        if (!date || date < from || date > to) continue;
        const ch = String(pick(o, "saleschannel", "salesChannel") || "");
        if (!re.test(ch)) continue;
        if (skuRe && !(o.list || o.items || []).some((it) => skuRe.test(String(pick(it, "sku") || "")))) continue;
        out.push({
          account: acc.name, number: pick(o, "number"), channel: ch,
          warehouse: String(whName[String(pick(o, "warehousecode", "warehouseCode"))] || pick(o, "warehousename", "warehouse") || ""),
          status: pick(o, "status"), orderdate: pick(o, "orderdate"), created: pick(o, "createdatetime"), shippingdate: pick(o, "shippingdate"),
          items: (o.list || o.items || []).map((it) => ({ sku: String(pick(it, "sku") || "").trim(), name: String(pick(it, "name") || ""), qty: Number(pick(it, "number", "quantity", "qty") || 0), total: Number(it.totalprice || 0), vat: Number(it.totalprice_vat || 0) })),
        });
      }
    }
  }
  res.status(200).json({ from, to, ch: re.source, orders: out, at: new Date().toISOString() });
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const accs = accounts();
  if (!accs.length) return res.status(503).json({ configured: false });
  try {
    if (/[?&]probe=1/.test(req.url || "")) return await probe(res, accs);
    if (/[?&]byloc=1/.test(req.url || "")) return await byLocation(res, accs, new URL(req.url, "http://x"));
    if (/[?&]range=1/.test(req.url || "")) return await rangeOf(res, accs, new URL(req.url, "http://x"));
    if (/[?&]amount=1/.test(req.url || "")) return await amountOf(res, accs, new URL(req.url, "http://x"));
    if (/[?&]orders=1/.test(req.url || "")) return await orderList(res, accs, new URL(req.url, "http://x"));
    if (/[?&]transfers=1/.test(req.url || "")) return await transfers(res, accs, new URL(req.url, "http://x"));
    if (!KV_URL || !KV_TOKEN) return res.status(503).json({ error: "storage not configured" });
    const t0 = Date.now();
    const months = monthsUntilNow();
    const cur = months[months.length - 1];
    const saved = await kv(months.map((m) => ["GET", KEY(m)]));
    const data = {};
    let partial = false;
    for (let i = 0; i < months.length; i++) {
      const m = months[i];
      let v = null;
      try { v = saved[i] ? JSON.parse(saved[i]) : null; } catch (_) {}
      const stale = !v || (m === cur && Date.now() - new Date(v.at).getTime() > CUR_MAX_AGE);
      if (stale && Date.now() - t0 < BUDGET_MS) {
        try {
          v = await buildMonth(accs, m);
          await kv([["SET", KEY(m), JSON.stringify(v)]]);
        } catch (e) {
          console.error("zort-sales", m, e.message);
          if (!v) partial = true;
        }
      } else if (!v) partial = true;
      if (v) data[m] = v;
    }
    const got = months.filter((m) => data[m]);
    const sales = {};
    got.forEach((m) => Object.entries(data[m].sales).forEach(([k, q]) => (sales[k] = (sales[k] || 0) + q)));
    res.status(200).json({ from: got[0] || null, to: got[got.length - 1] || null, months: got, partial, sales, at: new Date().toISOString() });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e).slice(0, 200) });
  }
};
