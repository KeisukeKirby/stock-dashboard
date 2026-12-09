/* Socks・Oleno・Coolcore・Tabi の在庫シート: Zort の在庫から該当する SKU だけを取り出して表示する。
   Socks    = VFF の靴下 (商品名に Socks を含む VFF の SKU) + Barefoot Japan (BFJ)
   Oleno    = 品番が OLN で始まる SKU
   Coolcore = 品番が CC・CP で始まる SKU
   Tabi     = 品番が MTB で始まる SKU (Marugo TabiRela)
   VFF の靴下は VFF の在庫一覧には出さない (app.js の isSocks で除いている)。 */
(() => {
  const $ = (id) => document.getElementById(id);
  const t = (k, p) => window.I18N.t(k, p);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const nf = (v) => (v == null ? "" : v === 0 ? "-" : v < 0 ? `(${Math.abs(v).toLocaleString("en-US")})` : v.toLocaleString("en-US"));
  const short = (g) => String(g).replace(" (Department)", " (Dept.)");
  const SIZES = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
  const isSize = (s) => SIZES.includes(String(s).toUpperCase()) || /^(F|FREE|ONE ?SIZE)$/i.test(s) || /^\d/.test(s);
  // サイズの並び: S・M・L… → 数字 (23-25 など) の小さい順 → そのほか
  const sizeKey = (s) => {
    const i = SIZES.indexOf(String(s).toUpperCase());
    if (i >= 0) return [0, i];
    const n = parseFloat(s);
    return Number.isFinite(n) ? [1, n] : [2, 0];
  };
  const isSocks = (name) => /socks?\b/i.test(String(name || ""));
  window.IS_SOCKS = isSocks;

  // 商品名から モデル・サイズ・カラー を取り出す。例: "BFJ Socks(L, Black)" / "CP Arm Sleeves (Black, L)" / "Headband Studio(Black)"
  function parseName(name) {
    const mm = /^(.*)\(([^()]*)\)\s*$/.exec(String(name || ""));
    if (!mm) return { model: String(name || "").trim(), size: "", color: "" };
    const parts = mm[2].split(",").map((x) => x.trim()).filter(Boolean);
    let size = "", color = "";
    if (parts.length === 1) (isSize(parts[0]) ? (size = parts[0]) : (color = parts[0]));
    else if (!isSize(parts[0]) && isSize(parts[parts.length - 1])) { size = parts[parts.length - 1]; color = parts.slice(0, -1).join(", "); }
    else { size = parts[0]; color = parts.slice(1).join(", "); }
    return { model: mm[1].trim(), size, color };
  }

  function sheet(cfg) {
    let data = null;
    const build = (z) => {
      const stores = z.locations.map((l) => l.name);
      const src = Object.fromEntries(z.locations.map((l) => [l.name, [...(l.accounts || [])]])); // 拠点 → 在庫を読んだアカウント
      const byCode = new Map();
      const add = (sku) => {
        let it = byCode.get(sku);
        if (!it) {
          const cn = window.OTHER_SHEET.consign();
          const p = parseName(z.names[sku] || (cn && cn.names && cn.names[sku]) || sku);
          it = { code: sku, ...p, qty: stores.map(() => 0) };
          byCode.set(sku, it);
        }
        return it;
      };
      z.locations.forEach((loc, k) => {
        for (const [sku, q] of Object.entries(loc.stock)) if (cfg.match(sku, z.names[sku])) add(sku).qty[k] += q;
      });
      // EDV の本倉庫 (คลังสินค้าหลัก) の在庫は Office に合算して、Office として出す
      const edvMain = stores.findIndex((n) => /^(คลังสินค้าหลัก|Office) \(EDV\)$/.test(n));
      const office = stores.indexOf("Office");
      if (edvMain >= 0 && office >= 0) {
        if ([...byCode.values()].some((it) => it.qty[edvMain])) src.Office = [...new Set([...(src.Office || []), "EDV"])]; // この表の品目が本倉庫にあれば Office は BFT + EDV
        byCode.forEach((it) => { it.qty[office] += it.qty[edvMain] || 0; it.qty.splice(edvMain, 1); });
        stores.splice(edvMain, 1);
      }
      // 委託先の在庫 (public/consign.json)。Central CL・Siam Discovery などはこの数に置き換え、Zort にない委託先は列を足す
      const cons = window.OTHER_SHEET.consign();
      if (cons) {
        for (const [store, m] of Object.entries(cons.stores || {})) {
          const mine = Object.entries(m).filter(([sku]) => cfg.match(sku, z.names[sku] || cfg.nameOf(sku, m)));
          if (!mine.length) continue; // 委託の表にこの表の品目がない拠点は Zort の数のまま (例: Pathwild の Oleno)
          let k = stores.indexOf(store);
          if (k < 0) {
            if (!mine.some(([, q]) => q)) continue;
            stores.push(store);
            byCode.forEach((it) => it.qty.push(0));
            k = stores.length - 1;
          }
          // 同じ委託先の Zort の列 (例: EDV の Central Chidlom → "Central CL (Department) (EDV)") は二重にならないよう 0 にする
          const base = (n) => {
            const x = n.replace(/\s*\((EDV|BFT)\)$/, "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/department$/, "");
            return /chidlom|^centralcl/.test(x) ? "centralcl" : /latphrao|lardprao/.test(x) ? "centrallatphrao" : /centralworld/.test(x) ? "centralworld"
              : /highland/.test(x) ? "highlander" : x;
          };
          stores.forEach((n, j) => { if (j !== k && base(n) === base(store)) byCode.forEach((it) => (it.qty[j] = 0)); });
          byCode.forEach((it) => (it.qty[k] = 0));
          delete src[store]; // 委託の表の数に置き換えた拠点は Zort の色にしない
          for (const [sku, q] of mine) add(sku).qty[k] = q;
        }
      }
      // 同じ商品 (モデル・カラー・サイズが同じ) で品番が分かれているもの (例: CP0001(GY,S) と CP0001(GY,S,24)) は 1 行にまとめる
      const same = new Map();
      for (const [code, it] of [...byCode.entries()].sort((a, b) => a[0].length - b[0].length || a[0].localeCompare(b[0], "en"))) {
        if (!it.color && !it.size) continue; // 商品名から読み取れないものはまとめない
        const k = [it.model, it.color, it.size].map((x) => String(x).toLowerCase().replace(/\s+/g, " ").trim()).join("|");
        const first = same.get(k);
        if (!first) { same.set(k, it); continue; }
        it.qty.forEach((q, i) => (first.qty[i] += q));
        (first.codes = first.codes || []).push(code); // Sales はまとめた品番すべての合計
        byCode.delete(code);
      }
      const mk = (it) => it.model.replace(/^VFF\s+/, "").toLowerCase();
      const cfirst = new Map();
      const items = [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code, "en"));
      items.forEach((it, i) => { const k = `${mk(it)}|${it.color}`; if (!cfirst.has(k)) cfirst.set(k, i); });
      items.sort((a, b) => {
        const sa = sizeKey(a.size), sb = sizeKey(b.size);
        return mk(a).localeCompare(mk(b), "en") || cfirst.get(`${mk(a)}|${a.color}`) - cfirst.get(`${mk(b)}|${b.color}`) || sa[0] - sb[0] || sa[1] - sb[1];
      });
      return { stores, items, src, zortAt: window.ZORT_TIME(z.fetchedAt) };
    };

    function render() {
      const p = cfg.prefix;
      if (!data) { $(`${p}Note`).textContent = t("socks.noZort"); return; }
      const q = ($(`${p}q`).value || "").trim().toLowerCase();
      const onlyStock = $(`${p}Stock`).checked;
      const total = (it) => it.qty.reduce((a, v) => a + (v || 0), 0);
      // 在庫がある拠点 (マイナスを含む) だけを列にする
      const shown = data.stores.map((_, i) => i).filter((i) => data.items.some((it) => it.qty[i]));
      const rows = data.items.filter((it) => (!q || `${it.code} ${it.model} ${it.color} ${it.size}`.toLowerCase().includes(q)) && (!onlyStock || total(it) > 0));
      window.OTHER_SHEET.render({
        thead: $(`${p}Thead`), tbody: $(`${p}Tbody`), title: t(`${cfg.key}.sheetTitle`), stores: data.stores, shown, rows, src: data.src,
        asof: t("zort.asof", { t: `Zort ${data.zortAt}` }), modelOf: (it) => it.model.replace(/^VFF\s+/, ""),
      });
      $(`${p}Count`).textContent = rows.length === data.items.length ? t("count.all", { n: data.items.length }) : t("count.of", { n: data.items.length, m: rows.length });
      $(`${p}Note`).textContent = t(`${cfg.key}.note`);
    }

    window.OTHER_SHEET.salesReady.then(() => data && render());
    window.OTHER_SHEET.onSales(() => data && render());
    [`${cfg.prefix}q`, `${cfg.prefix}Stock`].forEach((id, n) => $(id).addEventListener(n === 0 ? "input" : "change", render));
    window.I18N.onChange(render);
    let shownAt = null, lastZ = null;
    window.OTHER_SHEET.consignReady.then(() => { if (lastZ) { data = build(lastZ); render(); } });
    const show = (z) => {
      lastZ = z || lastZ;
      if (!z) return render();
      data = build(z);
      shownAt = z.fetchedAt;
      render();
    };
    show(window.ZORT_CACHED);
    if (window.ZORT) window.ZORT.then((fresh) => { if (fresh && fresh.fetchedAt !== shownAt) show(fresh); else if (!data) render(); });
    window.addEventListener("zort-update", (e) => { if (e.detail.fetchedAt !== shownAt) show(e.detail); });
  }

  // nameOf: Zort の商品名がない品番 (委託の表にだけある品番) の判定用
  const vffSockCode = (sku) => /^VFF00(2[7-9])\(/.test(sku);
  sheet({ prefix: "s", key: "socks", match: (sku, name) => (sku.startsWith("VFF") && (isSocks(name) || (!name && vffSockCode(sku)))) || /^BFJ\d/.test(sku), nameOf: () => "" });
  sheet({ prefix: "o", key: "oleno", match: (sku) => /^OLN\d/.test(sku), nameOf: () => "" });
  sheet({ prefix: "c", key: "coolcore", match: (sku) => /^(CC|CP)\d/.test(sku), nameOf: () => "" });
  sheet({ prefix: "t", key: "tabi", match: (sku) => /^MTB\d/.test(sku), nameOf: () => "" }); // Tabi = Marugo TabiRela (品番 MTB)
})();
