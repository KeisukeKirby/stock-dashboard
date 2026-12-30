/* Refill engine — 補充内容の計算 (ブラウザと Node の両方で使う。数字はすべて refill_rules.json から読む)
   Refill.compute(data, rules, opts) → { asOf, stores: { id: {...} }, order, checks, officeTotals }
   data = { asOf, names, wh: { "ACC|倉庫": { sku: qty } }, consign: { 拠点: { sku: qty } }, orders, deptSales, transfers, po }
   opts = { selected: [storeId], overrides: { storeId: { sku: qty } }, force: { storeId: "send" | "skip" },
            arrivals: { PO番号: "YYYY-MM-DD" }, stockOverride: { office: { sku: qty }, stores: { id: { sku: qty } } } } */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Refill = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const DAY = 86400000;
  const dnum = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const dstr = (n) => new Date(n).toISOString().slice(0, 10);
  const addDays = (s, n) => dstr(dnum(s) + n * DAY);
  const weekday = (s) => new Date(dnum(s)).getUTCDay();
  const key = (acc, wh) => `${acc}|${String(wh).trim()}`;
  const up = (s) => String(s || "").toUpperCase().replace(/\s+/g, " ").trim();
  const SIZE_RE = /^((M|W|U|Y|K)\s?\d{2}(\.5)?|X{0,3}S|M|L|X{1,3}L|\d{2}(\.5)?(-\d{2})?|FREE|F|OS)$/i;
  const SML = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
  const sizeRank = (s) => {
    const m = /^([MWUYK])\s?(\d{2}(?:\.5)?)$/i.exec(s || "");
    if (m) return ({ K: -200, Y: -100, W: 0, U: 100, M: 200 })[m[1].toUpperCase()] + parseFloat(m[2]);
    const i = SML.indexOf(up(s));
    if (i >= 0) return 400 + i;
    const n = parseFloat(s);
    return Number.isFinite(n) ? 500 + n : 999;
  };
  const titleCase = (s) => s.replace(/\b(i{1,3}|iv|vi{0,3}|fg|ls|wp|evo|kso|ul|tng|shr|aso|cp|bfj|vff)\b/gi, (x) => x.toUpperCase()).replace(/\b[a-z]/g, (x) => x.toUpperCase());

  // ---- 商品 (品番 → タイプ・モデル・色・サイズ) ----
  function buildCatalog(names, rules) {
    const T = Object.fromEntries(Object.entries(rules.skuTypes).filter(([k]) => k[0] !== "_").map(([k, v]) => [k, new RegExp(v)]));
    const canon = (sku) => {
      sku = String(sku || "").trim();
      for (const m of rules.skuMerge || []) if (sku.startsWith(m.from)) return m.to + sku.slice(m.from.length);
      return sku;
    };
    const raw = {};
    const parse = (sku) => {
      let name = String((rules.nameFixes || {})[sku] || names[sku] || "").replace(/\s+/g, " ").trim();
      const base = (/^[A-Z]+\d+/.exec(sku) || [sku])[0];
      const codeParts = (/\((.*)\)\s*$/.exec(sku.replace(/\)\(/g, ",")) || [, ""])[1].split(",").map((x) => x.trim()).filter(Boolean);
      let model = name, parts = [];
      // 名前の末尾に続くかっこだけを色・サイズとして読む (「Comod (Y) Life(26-28, Orange)」の (Y) はモデル名の一部)
      const groups = [];
      for (let m; (m = /\(([^()]*(?:\([^()]*\))?[^()]*)\)\s*$/.exec(model)); model = model.slice(0, m.index).trim()) groups.unshift(m[1]);
      if (groups.length) parts = groups.join(",").split(",").map((x) => x.trim()).filter(Boolean);
      let size = "", color = "";
      for (const p of parts) {
        const p2 = p.replace(/\s*\(.*$/, "");
        if (!size && SIZE_RE.test(p2)) size = p2.replace(/\s/g, ""); else if (!color) color = p;
      }
      if (!size && !T.coolcore.test(sku) && codeParts.length > 1 && SIZE_RE.test(codeParts[codeParts.length - 1])) size = codeParts[codeParts.length - 1];
      let type = "other";
      if (T.ignore.test(sku)) type = "other";
      else if (T.vffSocks.test(sku) || (T.vff.test(sku) && /socks?\b/i.test(name)) || T.bfj.test(sku)) type = "socks";
      else if (T.vff.test(sku)) type = "vff";
      else if (T.vivo.test(sku)) type = "vivo";
      else if (T.oleno.test(sku)) type = "oleno";
      else if (T.coolcore.test(sku)) type = "coolcore";
      const brand = type === "vff" ? "VFF" : type === "vivo" ? "Vivo" : type === "oleno" ? "Oleno" : type === "coolcore" ? "Coolcore" : T.bfj.test(sku) ? "BFJ Socks" : type === "socks" ? "VFF Socks" : "Other";
      model = model.replace(/^(VFF|Vivo|Vivobarefoot|OLENO รุ่น|Coolcore)\s+/i, "").replace(/[\u0E00-\u0E7F]+/g, "").replace(/\s+/g, " ").trim();
      return { sku, base, type, brand, model, color: color || codeParts[0] || "-", size: size || "-", name, old: type === "coolcore" && !new RegExp(rules.oldCoolcore.keepPattern).test(name) };
    };
    const get = (sku) => raw[sku] || (raw[sku] = parse(sku));
    // 同じ品番 (base) の中でモデル名の書き方がゆれているときは、いちばん多い書き方に揃える
    const finish = (skus) => {
      const byBase = {};
      for (const s of skus) { const p = get(s); if (!p.model) continue; const b = (byBase[p.base] = byBase[p.base] || {}); const k = up(p.model); (b[k] = b[k] || { n: 0, forms: {} }).n++; b[k].forms[p.model] = (b[k].forms[p.model] || 0) + 1; }
      for (const s of skus) {
        const p = get(s), b = byBase[p.base];
        if (!b) { p.model = p.model || p.base; continue; }
        const k = p.model ? up(p.model) : Object.keys(b).sort((x, y) => b[y].n - b[x].n)[0];
        const forms = b[k].forms, best = Object.keys(forms).sort((x, y) => forms[y] - forms[x] || (x < y ? -1 : 1))[0];
        p.model = /[a-z]/.test(best) && !/\b[a-z]{2,}\b/.test(best.replace(/^[A-Z]/, "")) ? best : titleCase(best);
      }
    };
    return { canon, get, finish };
  }
  const sameItem = (a, b) => up(a) === up(b);
  const inList = (list, p) => (list || []).some((x) => sameItem(x.model, p.model) && (x.colors === "*" || !x.colors || x.colors.some((c) => sameItem(c, p.color))) && (!x.sizes || x.sizes.includes(p.size)));

  // ---- 補充日・締め切り ----
  function nextRefill(store, asOf) {
    const r = store.refill;
    for (let i = 0; i < 40; i++) {
      const d = addDays(asOf, i);
      if (r.weekday != null && weekday(d) === r.weekday) return d;
      if (r.monthDays) {
        const day = +d.slice(8, 10), last = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).getUTCDate();
        if (r.monthDays.some((x) => Math.min(x, last) === day)) return d;
      }
    }
    return asOf;
  }
  const intervalMonths = (store, rules) => (store.refill.weekday != null ? rules.target.interval.weekly : rules.target.interval.twiceMonthly);
  function deadlineOf(store, refillDate, rules) {
    return store.kind === "dept"
      ? { date: addDays(refillDate, -rules.notify.deptDaysBefore), hour: null, type: "notify" }
      : { date: refillDate, hour: rules.notify.directHour, type: "instruct" };
  }

  function compute(data, rules, opts) {
    opts = opts || {};
    const asOf = data.asOf, asOfN = dnum(asOf), MD = rules.monthDays;
    const yearStart = `${rules.year}-01-01`;
    const cat = buildCatalog(data.names || {}, rules);
    const S = rules.stores, ids = rules.storeOrder.filter((id) => S[id]);
    const hold = rules.holdWarehouse.name;
    const flags = []; // 全体の要確認
    const add = (o, k, q) => { o[k] = (o[k] || 0) + q; };

    // ---- 倉庫の在庫 (品番を合算後の品番に直す。マイナスは 0) ----
    const whStock = {}, negatives = [], members = {}; // members: 合算後の品番 → [{ acc, wh, sku, qty }]
    for (const [k, st] of Object.entries(data.wh || {})) {
      const o = (whStock[k] = {});
      for (const [sku, q0] of Object.entries(st)) {
        const c = cat.canon(sku);
        let q = Number(q0) || 0;
        if (q < 0) { negatives.push({ wh: k, sku, qty: q }); q = 0; }
        add(o, c, q);
        if (q > 0) (members[c] = members[c] || []).push({ wh: k, sku, qty: q });
      }
    }
    const storeOfWh = {}; // "ACC|倉庫" → 店 (在庫・伝票の倉庫)
    for (const id of ids) {
      for (const [a, w] of S[id].stock || []) storeOfWh[key(a, w)] = id;
      for (const [a, w] of Object.entries(S[id].dn || {})) storeOfWh[key(a, w)] = storeOfWh[key(a, w)] || id;
    }
    const officeWh = new Set();
    for (const list of Object.values(rules.office.sources)) for (const [a, w] of list) officeWh.add(key(a, w));
    for (const [a, w] of Object.entries(rules.office.dnFrom)) officeWh.add(key(a, w));

    // ---- 販売 (受注 → 区分ごと・品番ごと・日ごと) ----
    const ch = rules.channels, online = new Set(ch.onlineChannels), eventWh = new Set(ch.eventWarehouses), consWh = new Set(ch.consignWarehouses), ignoreWh = new Set(ch.ignoreWarehouses);
    const salesWh = {};
    for (const id of ids) for (const [a, w] of S[id].salesWarehouses || []) salesWh[key(a, w)] = id;
    const wk = rules.paradisePark.weekendOnline, wkCh = new Set(wk.channels);
    const special = (d, cls) => (rules.specialPeriods || []).find((p) => d >= p.from && d <= p.to && (!p.kinds || p.kinds.includes(cls)));
    const inWeekend = (dt) => {
      const d = dt.slice(0, 10), w = weekday(d), t = dt.length > 10 ? dt.slice(11, 16) : "";
      const hasTime = t && t !== "00:00", h = hasTime ? +t.slice(0, 2) + +t.slice(3, 5) / 60 : null;
      if (w === 6) return true;
      if (w === wk.from.weekday) return h == null || h >= wk.from.hour;
      if (w === wk.to.weekday) return h == null || h < wk.to.hour;
      return false;
    };
    const rec = []; // { d, sku, q, cls, wkend }
    const classify = (o) => {
      const w = String(o.wh || "").trim(), no = String(o.no || "");
      if (consWh.has(w) || (ch.consignNumberPrefix.some((p) => no.startsWith(p)) && !o.ch)) return "consign";
      if (online.has(o.ch)) return "online";
      if (eventWh.has(w)) return "event";
      if (ignoreWh.has(w)) return null;
      if (salesWh[key(o.acc, w)]) return salesWh[key(o.acc, w)];
      if (officeWh.has(key(o.acc, w)) || w === hold) return "online";
      return "other";
    };
    for (const o of data.orders || []) {
      if (/void|cancel/i.test(o.status || "")) continue;
      const d = String(o.dt || "").slice(0, 10);
      if (!d || d > asOf || d < yearStart) continue;
      const cls = classify(o);
      if (!cls) continue;
      const wkend = cls === "online" && wkCh.has(o.ch) && d >= wk.since && inWeekend(String(o.dt)) && !(wk.excludeSpecialPeriods && special(d, "online"));
      for (const it of o.items || []) if (it.q) rec.push({ d, sku: cat.canon(it.sku), q: it.q, cls, wkend });
    }
    for (const r of data.deptSales || []) if (r.d <= asOf && r.d >= yearStart && r.q) rec.push({ d: r.d, sku: cat.canon(r.sku), q: r.q, cls: r.store, wkend: false });

    // 品番ごとの集計
    const stat = {}; // sku → { cls: { q, first, byDate } , company: {...}, special, wk: {...} }
    const bump = (o, d, q) => { o.q += q; if (q > 0 && (!o.first || d < o.first)) o.first = d; (o.days[d] = (o.days[d] || 0) + q); };
    const cell = (sku, k) => { const s = (stat[sku] = stat[sku] || {}); return s[k] || (s[k] = { q: 0, first: null, days: {} }); };
    for (const r of rec) {
      bump(cell(r.sku, r.cls), r.d, r.q);
      bump(cell(r.sku, "company"), r.d, r.q);
      if (r.wkend) bump(cell(r.sku, "wkend"), r.d, r.q);
      if (special(r.d, r.cls)) bump(cell(r.sku, "special"), r.d, r.q);
    }
    const months = (first) => (first ? Math.max(1, (asOfN - dnum(first)) / DAY / MD + 1 / MD) : 0);
    const avgOf = (c) => (c && c.q > 0 && c.first ? c.q / months(c.first) : 0);
    const since = (c, from, to) => { if (!c) return 0; let n = 0; for (const d in c.days) if (d >= from && (!to || d <= to)) n += c.days[d]; return n; };
    // 店の販売 (Paradise Park は 店頭 + 週末オンライン出荷)
    const ppId = rules.paradisePark.store;
    const storeCell = (sku, id) => {
      const s = stat[sku] || {}, a = s[id];
      if (id !== ppId || !s.wkend) return a;
      const o = { q: 0, first: null, days: {} };
      for (const c of [a, s.wkend]) if (c) { o.q += c.q; if (c.first && (!o.first || c.first < o.first)) o.first = c.first; for (const d in c.days) o.days[d] = (o.days[d] || 0) + c.days[d]; }
      return o;
    };

    // ---- 商品の一覧 ----
    const skus = new Set();
    for (const st of Object.values(whStock)) for (const s in st) skus.add(s);
    for (const st of Object.values(data.consign || {})) for (const s in st) skus.add(cat.canon(s));
    for (const s in stat) skus.add(s);
    for (const t of data.transfers || []) for (const it of t.items) skus.add(cat.canon(it.sku));
    cat.finish([...skus]);
    const P = (sku) => cat.get(sku);

    // ---- 移動伝票 (補充・返品・保留・店に向かっている在庫) ----
    const tx = {}; // 店 → 品番 → { refills: [{d,q,no}], transit, transitDocs, returns: [{d,q,no}], holdOut: [{d,q}], holdBack: [{d,q}] }
    const txOf = (id, sku) => { const a = (tx[id] = tx[id] || {}); return a[sku] || (a[sku] = { refills: [], transit: 0, docs: [], returns: [], holdOut: [], holdBack: [] }); };
    for (const t of data.transfers || []) {
      if (/void|cancel/i.test(t.status || "") || !t.d || t.d > asOf) continue;
      const fromS = storeOfWh[key(t.acc, t.from)], toS = storeOfWh[key(t.acc, t.to)], pending = /pending|wait/i.test(t.status || "");
      const fromHold = String(t.from).trim() === hold, toHold = String(t.to).trim() === hold;
      if (fromS === toS) continue;
      for (const it of t.items) {
        const sku = cat.canon(it.sku), q = it.q;
        if (!q) continue;
        if (toS) {
          const x = txOf(toS, sku);
          if (fromHold) { if (!pending) x.holdBack.push({ d: t.d, q }); }
          else if (pending) { x.transit += q; if (!x.docs.includes(t.no)) x.docs.push(t.no); }
          else x.refills.push({ d: t.d, q, no: t.no });
        }
        if (fromS) {
          const x = txOf(fromS, sku);
          if (toHold) { if (!pending) x.holdOut.push({ d: t.d, q }); }
          else x.returns.push({ d: t.d, q, no: t.no, pending });
        }
      }
    }
    const holdQty = (x) => {
      if (!x || !x.holdOut.length) return 0;
      const from = addDays(asOf, -rules.holdWarehouse.windowDays);
      const outs = x.holdOut.filter((o) => o.d >= from);
      if (!outs.length) return 0;
      const first = outs.reduce((a, o) => (o.d < a ? o.d : a), outs[0].d);
      const out = outs.reduce((a, o) => a + o.q, 0), back = x.holdBack.filter((o) => o.d >= first).reduce((a, o) => a + o.q, 0);
      return Math.max(0, out - back);
    };

    // ---- 在庫 ----
    const so = opts.stockOverride || {};
    const consignOf = (id) => { const c = (data.consign || {})[S[id].consign] || {}; const o = {}; for (const [s, q] of Object.entries(c)) add(o, cat.canon(s), Math.max(0, q)); return o; };
    const consignCache = {};
    const storeStock = (id, sku) => {
      if (so.stores && so.stores[id]) return so.stores[id][sku] || 0;
      if (S[id].consign) return (consignCache[id] = consignCache[id] || consignOf(id))[sku] || 0;
      let q = 0;
      for (const [a, w] of S[id].stock) q += (whStock[key(a, w)] || {})[sku] || 0;
      return q + holdQty((tx[id] || {})[sku]);
    };
    // 補充元: その店へ出せる会社 (その会社に店の倉庫がある) のオフィス在庫だけ
    const officeParts = (id, sku) => {
      const p = P(sku), out = [];
      for (const [a, w] of rules.office.sources[p.type] || []) {
        if (id && !(S[id].dn || {})[a]) continue;
        const q = (whStock[key(a, w)] || {})[sku] || 0;
        if (q > 0) out.push({ acc: a, wh: w, qty: q });
      }
      return out;
    };
    const officeUsed = {}; // sku → acc → 今回の補充で使った数 (先に計算した店の分を引く)
    const officeQty = (id, sku) => {
      if (so.office) return Math.max(0, (so.office[sku] || 0) - Object.values(officeUsed[sku] || {}).reduce((a, b) => a + b, 0));
      return officeParts(id, sku).reduce((a, x) => a + Math.max(0, x.qty - ((officeUsed[sku] || {})[x.acc + "|" + x.wh] || 0)), 0);
    };
    const officeAll = (sku) => (so.office ? so.office[sku] || 0 : officeParts(null, sku).reduce((a, x) => a + x.qty, 0));

    // ---- 次回入荷 ----
    const poIdx = {};
    for (const it of data.po || []) {
      const k = [up(String(it.model).replace(/^VFF\s+/i, "")), up(it.color), up(it.size)].join("|");
      for (const l of it.lines || [{ po: it.po, etd: it.etd, qty: it.qty }]) {
        if (!l.etd) continue;
        const d0 = new Date(dnum(l.etd)); d0.setUTCMonth(d0.getUTCMonth() + (rules.leadTimeMonths.vff || 1));
        const arr = (opts.arrivals || {})[l.po] || dstr(d0.getTime());
        (poIdx[k] = poIdx[k] || []).push({ po: l.po, d: arr, q: l.qty });
      }
    }
    const arrivalOf = (p) => {
      const list = (poIdx[[up(p.model), up(p.color), up(p.size)].join("|")] || []).slice().sort((a, b) => (a.d < b.d ? -1 : 1));
      if (!list.length) return null;
      return { d: list[0].d, q: list.filter((x) => x.d === list[0].d).reduce((a, x) => a + x.q, 0), total: list.reduce((a, x) => a + x.q, 0), po: list[0].po };
    };
    const pick = (table, v, field) => { for (const r of table) if (r[field] == null || v < r[field]) return r.factor; return 1; };

    // ---- ランク ----
    const G = rules.grade;
    const levelKey = (p, level) => (level === "sku" ? p.sku : level === "model" ? `${p.type}|${up(p.model)}` : `${p.type}|${up(p.model)}|${up(p.color)}`);
    const agg = {}; // 区分 → レベルのキー → { q, first }
    const aggOf = (k, lk) => { const a = (agg[k] = agg[k] || {}); return a[lk] || (a[lk] = { q: 0, first: null }); };
    for (const sku of skus) {
      const p = P(sku);
      for (const k of [...ids, "company"]) {
        const c = k === "company" ? (stat[sku] || {}).company : storeCell(sku, k);
        if (!c || c.q <= 0) continue;
        for (const lk of [levelKey(p, G.level), "M:" + levelKey(p, "model")]) { const a = aggOf(k, lk); a.q += c.q; if (c.first && (!a.first || c.first < a.first)) a.first = c.first; }
      }
    }
    const gradeOf = (id, p) => {
      const a = (agg[id] || {})[levelKey(p, G.level)], m = (agg.company || {})["M:" + levelKey(p, "model")];
      const v = avgOf(a);
      if (!(v > 0)) return "D";
      if ((p.type === "vff" || p.type === "vivo") && m && avgOf(m) >= G.sModelCompanyPerMonth) return "S";
      return v >= G.A ? "A" : v >= G.B ? "B" : "C";
    };

    // ---- 4.5 チャネル別の販売比率 ----
    const classKind = (c) => (S[c] ? S[c].kind : c);
    const shareOf = (sku) => {
      const s = stat[sku] || {}, out = {}, from = rules.allocation.shareFrom;
      let tot = 0;
      for (const c of [...ids, "online", "event", "consign"]) {
        let q = since(s[c], from, asOf);
        if (c === "online") q += 0; // 週末オンライン出荷はオンラインに数える (Paradise Park には数えない)
        if (q > 0) { out[c] = { qty: q }; tot += q; }
      }
      for (const c in out) { const w = (rules.kinds[classKind(c)] || {}).weight || 1; out[c].pct = (out[c].qty / tot) * 100; out[c].weight = w; out[c].score = out[c].pct * w; }
      return { tot, by: out };
    };

    // ---- 店 × 商品の必要数 (全店ぶん。在庫が少ない商品の振り分けは全店の必要数で決める) ----
    const refillDate = {}, rowsBy = {};
    for (const id of ids) refillDate[id] = nextRefill(S[id], asOf);
    const newSince = addDays(asOf, -Math.round(rules.newProducts.withinMonths * MD));
    const isNew = (p) => inList(rules.newProducts.list, p) || (() => { const m = (agg.company || {})["M:" + levelKey(p, "model")]; return !!(m && m.first && m.first >= newSince); })();
    function baseRow(id, sku) {
      const st = S[id], p = P(sku), x = (tx[id] || {})[sku] || { refills: [], transit: 0, docs: [], returns: [] };
      const c = storeCell(sku, id), s = stat[sku] || {};
      const last = x.refills.slice().sort((a, b) => (a.d < b.d ? 1 : -1))[0] || null;
      const lastQ = last ? x.refills.filter((r) => r.d === last.d).reduce((a, r) => a + r.q, 0) : 0;
      const stock = storeStock(id, sku), soldSince = last ? since(c, last.d, asOf) : null;
      const retSince = last ? x.returns.filter((r) => r.d >= last.d && !r.pending).reduce((a, r) => a + r.q, 0) : 0;
      const avg = avgOf(c), comp = s.company;
      const row = {
        sku, type: p.type, brand: p.brand, model: p.model, color: p.color, size: p.size, grade: gradeOf(id, p),
        lastRefill: last ? { d: last.d, q: lastQ, no: last.no } : null,
        stockAfterLast: last ? stock + soldSince + retSince : null, soldSince,
        stock, transit: x.transit, transitDocs: x.docs, avg, sold: c ? c.q : 0, firstSale: c ? c.first : null,
        office: officeQty(id, sku), officeAll: officeAll(sku), arrival: p.type === "vff" ? arrivalOf(p) : null,
        company: comp ? comp.q : 0, companyAvg: avgOf(comp), companySpecial: s.special ? s.special.q : 0,
        need: 0, auto: 0, qty: 0, reason: [], excluded: null, target: null,
      };
      if (id === ppId) row.pp = { pos: s[id] ? s[id].q : 0, weekend: s.wkend ? s.wkend.q : 0 };
      return row;
    }
    function exclusion(id, row) {
      const st = S[id], p = P(row.sku);
      if (inList(rules.discontinued, p)) return "Discontinued";
      if (p.old) return "Old Coolcore item (no CP) - sell at events";
      if (st.onlyModels && st.onlyModels[p.type] && !st.onlyModels[p.type].some((m) => up(p.model).includes(up(m)))) return `Not carried at ${st.name} (${p.brand}: ${st.onlyModels[p.type].join(", ")} only)`;
      if (inList(st.exclude, p)) return `Not carried at ${st.name}`;
      const x = (tx[id] || {})[row.sku];
      const ret = x && x.returns.filter((r) => dnum(r.d) > asOfN - rules.returnBlockDays * DAY).sort((a, b) => (a.d < b.d ? 1 : -1))[0];
      if (ret) return `Returned from ${st.name} on ${ret.d} (${ret.no}) - no refill for ${rules.returnBlockDays} days`;
      return null;
    }
    const colorStock = {}, officeSizes = {};
    for (const id of ids) {
      const rows = (rowsBy[id] = []);
      for (const sku of skus) {
        const p = P(sku);
        if (!S[id].types.includes(p.type)) continue;
        const row = baseRow(id, sku);
        if (!(row.stock || row.transit || row.sold || row.officeAll || row.company)) continue;
        rows.push(row);
        const ck = `${id}|${up(p.model)}|${up(p.color)}`;
        colorStock[ck] = (colorStock[ck] || 0) + row.stock + row.transit;
      }
    }
    for (const sku of skus) { const p = P(sku); if (officeAll(sku) > 0) { const k = `${up(p.model)}|${up(p.color)}`; officeSizes[k] = (officeSizes[k] || 0) + 1; } }

    const PPR = rules.paradisePark, T = rules.target;
    for (const id of ids) {
      const st = S[id], kind = rules.kinds[st.kind] || {}, iv = intervalMonths(st, rules);
      for (const row of rowsBy[id]) {
        const p = P(row.sku), have = row.stock + row.transit;
        row.excluded = exclusion(id, row);
        if (!row.excluded && rules.storeColorOnly.models.some((m) => sameItem(m, p.model)) && !(colorStock[`${id}|${up(p.model)}|${up(p.color)}`] > 0)) row.excluded = `${p.model}: only colors now in stock at ${st.name}`;
        if (!row.excluded && st.kind === "dept" && (p.type === "vff" || p.type === "vivo") && (officeSizes[`${up(p.model)}|${up(p.color)}`] || 0) < (kind.minOfficeSizes || 1) && row.officeAll > 0) row.excluded = `Department store: color has fewer than ${kind.minOfficeSizes} sizes left at the office`;
        if (row.excluded) continue;
        const shoe = p.type === "vff" || p.type === "vivo";
        const cover = row.companyAvg > 0 ? row.officeAll / row.companyAvg : Infinity;
        const fOffice = pick(T.officeCover, cover, "below");
        const arrM = row.arrival ? Math.max(0, (dnum(row.arrival.d) - asOfN) / DAY / MD) : Infinity;
        const fArr = pick(T.arrival, arrM, "withinMonths"), fType = T.type[p.type] || 1;
        const months = (iv + (T.safety[row.grade] || 0)) * fOffice * fArr * fType;
        row.target = { months, interval: iv, safety: T.safety[row.grade] || 0, office: fOffice, arrival: fArr, type: fType, cover };
        const graded = G.refill.includes(row.grade) || G.alwaysCarry.some((m) => sameItem(m, p.model));
        let need = 0;
        if (graded && row.avg > 0) {
          need = Math.ceil(row.avg * months - 1e-9) - have;
          if (need > 0) row.reason.push(`Grade ${row.grade}: ${row.avg.toFixed(2)}/mo x ${months.toFixed(2)} mo (interval ${iv} + safety ${row.target.safety}, office x${fOffice}, arrival x${fArr}, type x${fType}) = ${Math.ceil(row.avg * months - 1e-9)} - stock ${row.stock}${row.transit ? ` - in transit ${row.transit}` : ""}`);
        }
        if (graded && !(row.avg > 0) && G.alwaysCarry.some((m) => sameItem(m, p.model)) && have < 1) { need = Math.max(need, 1); row.reason.push("Always-carry model: keep 1"); }
        const ps = T.popularSize;
        if (need <= 0 && have < 1 && ps.types.includes(p.type) && row.company >= ps.companySoldThisYear) { need = 1; row.reason.push(`Popular size: company sold ${Math.round(row.company)} this year (>= ${ps.companySoldThisYear}) - keep 1`); }
        if (isNew(p) && shoe && rules.newProducts.sizes.includes(p.size) && have < rules.newProducts.fillQty) { const n = rules.newProducts.fillQty - have; if (n > need) { need = n; row.reason.push("New product: fill missing size"); } }
        if (id === ppId && shoe && cover > PPR.surplusOfficeMonths) {
          const m = (agg.company || {})["M:" + levelKey(p, "model")], c = (agg.company || {})[levelKey(p, "modelColor")] || m;
          const fresh = inList(rules.newProducts.list, p) || (c && c.first && c.first >= addDays(asOf, -Math.round(PPR.newWithinMonths * MD)));
          if (fresh && have < PPR.refillMaxPerSize && row.officeAll > 0) { const n = PPR.refillMaxPerSize - have; if (n > need) { need = n; row.reason.push(`Paradise Park: office surplus of a new model/color - up to ${PPR.refillMaxPerSize} per size`); } }
        }
        if (id === ppId) need = Math.min(need, Math.max(0, PPR.refillMaxPerSize - have));
        if (need > 0 && T.skipIfNoSaleSinceLastRefill && row.lastRefill && row.soldSince === 0 && have > 0) { row.skipNote = `No sale since last refill (${row.lastRefill.d})`; need = 0; }
        if (row.officeAll <= 0 && row.stock > T.officeZeroMaxStoreStock && id !== ppId) row.moveCandidate = row.stock - T.officeZeroMaxStoreStock;
        row.need = Math.max(0, need);
      }
    }

    // ---- 4.5 在庫が少ない商品の振り分け (オフィス在庫 < 全店の必要数の合計) ----
    const allocBasis = {}, grant = {}; // grant[sku][id] = 配る数 (null = 必要数どおり)
    for (const sku of skus) {
      const needs = ids.map((id) => [id, (rowsBy[id].find((r) => r.sku === sku) || {}).need || 0]).filter(([, n]) => n > 0);
      if (!needs.length) continue;
      const total = needs.reduce((a, [, n]) => a + n, 0), office = officeAll(sku);
      if (office >= total || office <= 0) continue;
      const sh = shareOf(sku), avail = Math.max(0, office - rules.allocation.officeReserve);
      const sum = Object.values(sh.by).reduce((a, x) => a + x.score, 0);
      const g = (grant[sku] = {});
      for (const [id, n] of needs) {
        const x = sh.by[id];
        if (!x || x.pct < rules.allocation.minSharePct) { g[id] = { qty: 0, why: x ? `Scarce: ${S[id].name} share ${x.pct.toFixed(0)}% < ${rules.allocation.minSharePct}%` : `Scarce: no sales at ${S[id].name} since ${rules.allocation.shareFrom}` }; continue; }
        const q = Math.min(n, Math.floor((avail * x.score) / sum + 1e-9));
        g[id] = { qty: q, why: `Scarce: office ${office} - reserve ${rules.allocation.officeReserve} = ${avail}; share ${x.pct.toFixed(0)}% x weight ${x.weight} -> ${q}` };
      }
      allocBasis[sku] = { sku, office, reserve: rules.allocation.officeReserve, avail, totalNeed: total, share: sh, needs: Object.fromEntries(needs), grant: Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.qty])) };
    }

    // ---- 4.8 計算の順番: K Village が最初、ほかは直近 4 週間の販売ペースが速い順 ----
    const pace = {}, from4 = addDays(asOf, -27);
    for (const id of ids) { let n = 0; for (const r of rowsBy[id]) n += since(storeCell(r.sku, id), from4, asOf); pace[id] = n / 4; }
    const order = ids.slice().sort((a, b) => (a === ids[0] ? -1 : b === ids[0] ? 1 : pace[b] - pace[a]));
    const selected = new Set(opts.selected && opts.selected.length ? opts.selected : ids);

    const result = { asOf, order, pace, stores: {}, negatives, flags, allocation: allocBasis };
    for (const id of order) {
      const st = S[id], rows = rowsBy[id], ov = (opts.overrides || {})[id] || {}, isSel = selected.has(id);
      const checks = [];
      for (const row of rows) {
        const p = P(row.sku);
        row.office = officeQty(id, row.sku);
        let q = row.need;
        if (q > 0 && grant[row.sku] && grant[row.sku][id]) { const g = grant[row.sku][id]; if (g.qty < q) { q = g.qty; row.reason.push(g.why); } }
        const [unit, min] = (st.units || {})[p.type] || [1, 1];
        if (q > 0) {
          let r = Math.max(min, Math.ceil(q / unit) * unit);
          if (r !== q) row.reason.push(`Rounded to unit ${unit}, minimum ${min}: ${q} -> ${r}`);
          if (r > row.office) { r = Math.floor(row.office / unit) * unit; if (r < min) r = row.office >= min && unit === 1 ? row.office : 0; row.reason.push(`Office has ${row.office}: send ${r}`); }
          q = r;
        }
        row.auto = q;
      }
      // 4.7 上限 (店の保管スペース・倉庫の作業量): 売れ筋・欠品の多い順に残す
      const prio = (r) => ({ S: 0, A: 1, B: 2, C: 3, D: 4 })[r.grade] * 10 + (r.stock + r.transit > 0 ? 1 : 0);
      const capBy = (limit, used, label) => {
        if (limit == null) return;
        let room = limit - used;
        for (const r of rows.filter((x) => x.auto > 0).sort((a, b) => prio(a) - prio(b) || b.avg - a.avg)) {
          if (r.auto <= room) { room -= r.auto; continue; }
          r.reason.push(`${label} limit ${limit}: cut ${r.auto} -> ${Math.max(0, room)}`); r.auto = Math.max(0, room); room = 0;
        }
      };
      capBy(st.storageLimit, rows.reduce((a, r) => a + r.stock + r.transit, 0), "Store storage");
      capBy(rules.limits.warehouseDailyQty, 0, "Warehouse daily work");

      // 4.7 今回補充するか・しないか
      const shoeRows = rows.filter((r) => (r.type === "vff" || r.type === "vivo") && r.auto > 0);
      const shoes = shoeRows.reduce((a, r) => a + r.auto, 0), totalAuto = rows.reduce((a, r) => a + r.auto, 0);
      const hotOut = rows.filter((r) => r.auto > 0 && (r.grade === "S" || r.grade === "A") && r.stock + r.transit <= 0);
      const reasons = [], kind = rules.kinds[st.kind] || {};
      const week = rows.reduce((a, r) => a + since(storeCell(r.sku, id), addDays(asOf, -6), asOf), 0);
      const lastAny = rows.map((r) => r.lastRefill && r.lastRefill.d).filter(Boolean).sort().pop() || null;
      const soldSinceAny = lastAny ? rows.reduce((a, r) => a + since(storeCell(r.sku, id), lastAny, asOf), 0) : null;
      if (totalAuto <= 0) reasons.push({ code: "nothing", text: "Nothing to refill" });
      if (st.types.some((t) => t === "vff" || t === "vivo") && shoes < rules.skip.minShoePairs && totalAuto > 0) reasons.push({ code: "fewShoes", text: `Shoes ${shoes} pairs < ${rules.skip.minShoePairs}`, soft: true });
      if (kind.weeklyMinSold != null && week < kind.weeklyMinSold && totalAuto > 0) reasons.push({ code: "slowWeek", text: `Sold ${week} in the last 7 days < ${kind.weeklyMinSold}`, soft: true });
      if (lastAny && dnum(lastAny) > asOfN - rules.skip.recentDays * DAY && soldSinceAny < rules.skip.recentMinSold && totalAuto > 0) reasons.push({ code: "recent", text: `Last refill ${lastAny}, sold ${soldSinceAny} since`, soft: true });
      if (!st.timingSensitive && totalAuto > 0 && !rows.some((r) => r.auto > 0 && r.stock + r.transit <= 0)) reasons.push({ code: "batch", text: "No stock-out line: combine with the next refill day", soft: true });
      const softOnly = reasons.length && reasons.every((r) => r.soft);
      let send = totalAuto > 0 && (!reasons.length || (softOnly && hotOut.length > 0));
      const notes = [];
      if (softOnly && hotOut.length) notes.push({ code: "hotOut", text: `Send anyway: ${hotOut.length} best-seller (S/A) line(s) out of stock` });
      const force = (opts.force || {})[id];
      if (force === "send") send = true; else if (force === "skip") send = false;

      // 数量の確定 (画面で直した数を優先。補充しないときは 0)
      for (const row of rows) {
        const manual = Object.prototype.hasOwnProperty.call(ov, row.sku);
        row.qty = manual ? Math.max(0, Math.min(Number(ov[row.sku]) || 0, row.office)) : send ? row.auto : 0;
        row.manual = manual;
        row.stockAfter = row.stock + row.transit + row.qty;
        row.mosNow = row.avg > 0 ? row.stock / row.avg : null;
        row.mosAfter = row.avg > 0 ? row.stockAfter / row.avg : null;
        row.officeAfter = row.office - row.qty;
        // 会社ごとに出す数 (会社をまたいだ伝票にしない)
        row.codes = [];
        if (row.qty > 0 && isSel) {
          let left = row.qty;
          const parts = so.office ? [{ acc: Object.keys(st.dn)[0], wh: rules.office.dnFrom[Object.keys(st.dn)[0]], qty: left }] : officeParts(id, row.sku);
          for (const x of parts) {
            const k = x.acc + "|" + x.wh, free = so.office ? left : x.qty - ((officeUsed[row.sku] || {})[k] || 0), n = Math.min(left, Math.max(0, free));
            if (n <= 0) continue;
            const srcs = (members[row.sku] || []).filter((m) => m.wh === key(x.acc, x.wh)).sort((a, b) => b.qty - a.qty);
            row.codes.push({ acc: x.acc, from: x.wh, code: (srcs[0] || { sku: row.sku }).sku, qty: n });
            ((officeUsed[row.sku] = officeUsed[row.sku] || {})[k] = ((officeUsed[row.sku] || {})[k] || 0) + n);
            left -= n;
          }
        }
        // 7 章: 前回補充直後の在庫 − 販売 − 返品 = 今の在庫 (補充前の在庫がマイナスになる行は要確認)
        if (row.lastRefill && row.stockAfterLast - row.lastRefill.q < 0) checks.push({ sku: row.sku, model: row.model, color: row.color, size: row.size, code: "beforeRefillNegative", diff: row.stockAfterLast - row.lastRefill.q, text: `Stock after last refill ${row.stockAfterLast} < refill qty ${row.lastRefill.q} (sold ${row.soldSince} since ${row.lastRefill.d}, stock now ${row.stock})` });
      }
      // Paradise Park などの返品
      const returns = [];
      if (st.warehouseRole) {
        for (const row of rows) {
          if (!(row.type === "vff" || row.type === "vivo") || row.stock <= 0) continue;
          let keep = Math.max(PPR.keepMin, Math.ceil(row.avg * PPR.keepMonths - 1e-9)), why = `Keep ${PPR.keepMonths} months of sales (${row.avg.toFixed(2)}/mo), minimum ${PPR.keepMin}`;
          const cg = row.companyAvg >= G.A || gradeOf(id, P(row.sku)) === "S";
          if (row.officeAll <= 0 && cg) { keep = PPR.keepMin; why = `Office has 0 of a best seller (company ${row.companyAvg.toFixed(1)}/mo): return for other channels, keep ${PPR.keepMin}`; }
          const q = row.stock - keep;
          if (q > 0) returns.push({ sku: row.sku, model: row.model, color: row.color, size: row.size, stock: row.stock, keep, qty: q, avg: row.avg, office: row.officeAll, reason: why, pp: row.pp });
        }
      }
      const cmp = (a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) || a.model.localeCompare(b.model) || a.color.localeCompare(b.color) || sizeRank(a.size) - sizeRank(b.size) || (a.size < b.size ? -1 : 1);
      rows.sort(cmp); returns.sort((a, b) => a.model.localeCompare(b.model) || a.color.localeCompare(b.color) || sizeRank(a.size) - sizeRank(b.size));
      const lines = rows.filter((r) => r.qty > 0);
      const sum = (list, f) => list.reduce((a, r) => a + (f(r) || 0), 0);
      const dl = deadlineOf(st, refillDate[id], rules);
      result.stores[id] = {
        id, name: st.name, kind: st.kind, selected: isSel, refillDate: refillDate[id], deadline: dl,
        decision: { send, forced: force || null, reasons, notes, shoes, week, lastRefill: lastAny, soldSinceLast: soldSinceAny, autoTotal: totalAuto },
        lines, rows,
        excluded: rows.filter((r) => r.excluded || (r.need > 0 && r.qty <= 0 && r.officeAll > 0) || r.skipNote).map((r) => ({ ...r, why: r.excluded || r.skipNote || (send ? r.reason[r.reason.length - 1] : "Store skipped this time") || "-" })),
        noOffice: rows.filter((r) => !r.excluded && r.officeAll <= 0 && (r.need > 0 || (r.stock + r.transit <= 0 && G.refill.includes(r.grade) && r.avg > 0))),
        moveCandidates: rows.filter((r) => r.moveCandidate > 0),
        allocation: Object.values(allocBasis).filter((a) => a.needs[id] != null),
        returns, checks,
        special: rows.filter((r) => r.companySpecial > 0),
        totals: {
          qty: sum(lines, (r) => r.qty), lines: lines.length, shoes: sum(lines.filter((r) => r.type === "vff" || r.type === "vivo"), (r) => r.qty),
          stock: sum(rows, (r) => r.stock), transit: sum(rows, (r) => r.transit), stockAfter: sum(rows, (r) => r.stockAfter), returns: sum(returns, (r) => r.qty),
          byType: lines.reduce((o, r) => (add(o, r.type, r.qty), o), {}),
        },
      };
    }
    // 7 章: オフィス在庫の合計が Zort (倉庫の数) と一致するか
    const officeTotals = {};
    for (const k of officeWh) {
      const rawSum = Object.values((data.wh || {})[k] || {}).reduce((a, q) => a + Math.max(0, Number(q) || 0), 0);
      const used = Object.values(whStock[k] || {}).reduce((a, q) => a + q, 0);
      officeTotals[k] = { zort: rawSum, used, ok: rawSum === used };
    }
    result.officeTotals = officeTotals;
    result.products = (sku) => P(sku);
    result.skuList = [...skus];
    result.share = shareOf;
    result.officeAll = officeAll;
    return result;
  }

  // 指示書 (Code・Model・Color・Size・Qty)。会社ごとに分ける
  function instruction(store) {
    const out = [];
    for (const r of store.lines) for (const c of r.codes.length ? r.codes : [{ acc: "", from: "", code: r.sku, qty: r.qty }]) out.push({ acc: c.acc, from: c.from, code: c.code, model: r.model, color: r.color, size: r.size, qty: c.qty, type: r.type });
    return out;
  }
  return { compute, instruction, nextRefill, deadlineOf, buildCatalog, sizeRank, addDays, weekday, dnum };
});
