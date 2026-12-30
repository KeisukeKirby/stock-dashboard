/* 最新のデータを取って、エンジンに渡す形にそろえる (ブラウザと Node の両方で使う)
   RefillData.load({ base, rules, asOf, onProgress, fetch }) → { asOf, names, wh, consign, orders, deptSales, transfers, po, meta }
   Vercel 関数の 1 回 60 秒の制限を超えないよう、受注は rules.sources.ordersChunkMonths か月ずつ取る。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RefillData = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const pad = (n) => String(n).padStart(2, "0");
  const today = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); // タイ時間
  function chunks(year, asOf, size) {
    const out = [], lastM = +asOf.slice(5, 7);
    for (let m = 1; m <= lastM; m += size) {
      const end = Math.min(m + size - 1, lastM), lastDay = new Date(Date.UTC(year, end, 0)).getUTCDate();
      out.push([`${year}-${pad(m)}-01`, `${year}-${pad(end)}-${pad(lastDay)}`]);
    }
    return out;
  }
  async function load(o) {
    const f = o.fetch || fetch, base = (o.base || "").replace(/\/$/, ""), rules = o.rules, asOf = o.asOf || today();
    const prog = o.onProgress || (() => {});
    const timing = {}, meta = { errors: [], timing, at: new Date().toISOString() };
    const get = async (label, path, tries) => {
      const t0 = Date.now();
      for (let i = 0; ; i++) {
        try {
          const r = await f(`${base}/${path}`, { cache: "no-store" });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const j = await r.json();
          if (j && j.error && !j.orders && !j.accounts && !j.stores) throw new Error(j.error);
          timing[label] = Date.now() - t0; prog(label, true);
          return j;
        } catch (e) {
          if (i >= (tries || 1)) { meta.errors.push(`${label}: ${e.message}`); timing[label] = Date.now() - t0; prog(label, false); return null; }
        }
      }
    };
    const year = rules.year, ranges = chunks(year, asOf, 1);
    const jobs = {
      stock: get("stock", "api/zort", 1),
      transfers: get("transfers", `api/zort-sales?transfers=1&wh=.&from=${year}-01-01&to=${asOf}`, 1),
      consign: get("consign", "api/source?f=consign", 1),
      po: get("po", "api/source?f=po", 1),
      dept: get("dept", "api/source?f=dept", 1),
    };
    // 受注は 1 か月ずつ、いくつか並行して取る (Zort への同時接続は控えめに)。
    // 終わった月は CDN に置いたものが返るので速い。今月分 (最後の 1 つ) を先に取り始める。
    const orderParts = new Array(ranges.length);
    const queue = ranges.map((_, i) => i).reverse();
    const worker = async () => { while (queue.length) { const i = queue.shift(); orderParts[i] = await get(`orders ${ranges[i][0].slice(0, 7)}`, `api/orders?ym=${ranges[i][0].slice(0, 7)}`, 1); } };
    await Promise.all([Promise.all(Array.from({ length: rules.sources.ordersParallel || 4 }, worker)), ...Object.values(jobs)]);
    const [stock, transfers, consign, po, dept] = await Promise.all([jobs.stock, jobs.transfers, jobs.consign, jobs.po, jobs.dept]);
    return normalize({ asOf, stock, transfers, consign, po, dept, orderParts }, meta);
  }
  function normalize(raw, meta) {
    meta = meta || { errors: [] };
    const wh = {}, names = (raw.stock && raw.stock.names) || {};
    for (const st of (raw.stock && raw.stock.stores) || []) for (const w of st.warehouses || []) wh[`${st.store}|${String(w.name).trim()}`] = w.stock || {};
    const orders = [];
    for (const part of raw.orderParts || []) for (const o of (part && part.orders) || []) {
      orders.push({ acc: o.account, wh: o.warehouse, ch: o.channel || "", no: o.number, status: o.status, dt: String(o.orderdate || o.created || ""), items: (o.items || []).map((i) => { if (i.name && !names[i.sku]) names[i.sku] = i.name; return { sku: i.sku, q: i.qty }; }) });
    }
    const transfers = [];
    for (const a of (raw.transfers && raw.transfers.accounts) || []) for (const t of a.docs || []) {
      transfers.push({ acc: a.account, no: String(t.number), d: t.date, status: t.status, from: t.from || "", to: t.to || "", items: (t.items || []).map((i) => { if (i.name && !names[i.sku]) names[i.sku] = i.name; return { sku: i.sku, q: i.qty }; }) });
    }
    meta.stockAt = raw.stock && raw.stock.fetchedAt;
    meta.stockStale = !!(raw.stock && raw.stock.stale);
    meta.consignDate = raw.consign && raw.consign.date;
    meta.dept = raw.dept ? { sources: raw.dept.sources, warn: raw.dept.warn, precise: raw.dept.precise } : null;
    meta.counts = { orders: orders.length, transfers: transfers.length, warehouses: Object.keys(wh).length };
    return { asOf: raw.asOf, names, wh, consign: (raw.consign && raw.consign.stores) || {}, orders, deptSales: (raw.dept && raw.dept.sales) || [], transfers, po: (raw.po && raw.po.items) || [], meta };
  }
  return { load, normalize, today, chunks };
});
