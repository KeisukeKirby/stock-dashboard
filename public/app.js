(() => {
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString("en-US");
  const t = (k, p) => window.I18N.t(k, p);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // Excel の表示形式 #,##0;\(#,##0\);\-  (空セルは空欄のまま)
  const nf = (v) => {
    if (v === null || v === undefined) return "";
    if (v === 0) return "-";
    const s = Math.abs(v).toLocaleString("en-US");
    return v < 0 ? `(${s})` : s;
  };

  // Excel の列幅 (文字数) → px : width * 7 + 5
  const COL_W = { code: 23.63, model: 15.27, color: 16.63, size: 10.91, qty: 12.36, ret: 11.18, rate: 8.5, mos: 8.5, sales: 10 }; // Excel 出力用
  // 画面の表は見やすさ優先で Code 列を隠し、各列を狭くする
  const VIEW_W = { model: 12.5, color: 14.5, size: 4.6, qty: 6, totQty: 6.6, myQty: 4.4, plan: 7.5, planPct: 10.5, ord: 9.6, chk: 3, info: 6.4, infoS: 4.8, ret: 5.6, rate: 5, mos: 5, sales: 7 };
  const VIEW_TEXT = ["model", "color", "size"];
  const shortModel = (m) => String(m || "").replace(/^VFF\s+/, "");
  const shortGroup = (g) => String(g).replace(" (Department)", " (Dept.)");
  // Excel で黄色に塗られていたマス ("<商品コード>@<店舗>@qty|ret")
  let HL = new Set();
  const isHl = (it, g, kind) => HL.size > 0 && g < data.stores.length && HL.has(`${it.code}@${data.stores[g]}@${kind}`);
  const px = (w) => Math.round(w * 7 + 5);

  // sort: "" = Excel の並び / "0".. = 店舗・オフィス / "store" = Store Total / "total" = Company Total
  const state = { q: "", stock: "", sort: "" };
  let data = null;
  let groups = [];

  const uniq = (arr) => [...new Set(arr)];
  const sizeKey = (s) => {
    const m = /^([A-Z]*)(\d+(?:\.\d+)?)$/.exec(s);
    return m ? [m[1], parseFloat(m[2])] : [s, 0];
  };
  const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);
  const fillSelect = (sel, values, labels = values) =>
    sel.insertAdjacentHTML("beforeend", values.map((v, i) => `<option value="${esc(v)}">${esc(labels[i])}</option>`).join(""));

  /* ---------- theme ---------- */
  const THEMES = ["auto", "light", "dark"];

  let theme = "auto";
  try { theme = localStorage.getItem("theme") || "auto"; } catch (_) {}
  const applyTheme = () => {
    if (theme === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
    $("themeLabel").textContent = t(`theme.${theme}`);
  };
  $("themeToggle").addEventListener("click", () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    try { localStorage.setItem("theme", theme); } catch (_) {}
    applyTheme();
  });
  applyTheme();

  /* ---------- tabs ---------- */
  let view = ["#detail", "#vivo", "#socks", "#oleno", "#coolcore", "#tabi", "#zero"].includes(location.hash) ? location.hash.slice(1) : "table";
  function showView(v, { scroll = false } = {}) {
    view = v;
    // Vivo は在庫一覧の中の切り替え (タブは「在庫一覧」のまま)
    document.querySelectorAll(".tab").forEach((tab) => tab.setAttribute("aria-selected", tab.dataset.view === (["vivo", "socks", "oleno", "coolcore", "tabi", "zero"].includes(v) ? "table" : v)));
    $("view-table").hidden = v !== "table";
    $("view-detail").hidden = v !== "detail";
    $("view-vivo").hidden = v !== "vivo";
    $("view-socks").hidden = v !== "socks";
    $("view-oleno").hidden = v !== "oleno";
    $("view-coolcore").hidden = v !== "coolcore";
    $("view-tabi").hidden = v !== "tabi";
    $("view-zero").hidden = v !== "zero";
    history.replaceState(null, "", v === "table" ? location.pathname + location.search : `#${v}`);
    if (v === "table") fitTable();
    else if (window.OTHER_SHEET) requestAnimationFrame(() => window.OTHER_SHEET.refitAll());
    if (scroll) $("view-table").scrollIntoView({ behavior: "smooth", block: "start" });
    if (window.EXPORT_BAR_UPDATE) window.EXPORT_BAR_UPDATE(); // 表示中の表のハイライトに合わせて「Export Excel」のバーを出し直す
  }
  document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => showView(tab.dataset.view)));
  document.querySelectorAll(".brand-switch button").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));

  /* ---------- 表を画面幅に合わせる (スクロールなし) ---------- */
  // 表の幅は列幅 (colgroup) の合計で決まるので、表を測り直さずに計算する (大きな表の再計算を避けて速くする)
  // 表示幅は ResizeObserver で覚えておき、描画のたびに測らない (測ると大きな表の再計算が起きて遅い)
  let lastFit = null, availW = 0, fitSig = "", fitW = 0;
  new ResizeObserver(() => { availW = $("sheet").clientWidth; fitTable(); }).observe($("sheet"));
  function fitTable() {
    const table = $("stockTable");
    const avail = availW;
    if (!avail) return;
    // 列の並びが変わったときだけ、実際の表の幅を 1 回測る (余白・罫線を含めた正確な幅。毎回は測らない)
    const sig = [...$("cols").children].map((c) => c.style.width).join(",");
    if (sig !== fitSig) {
      table.style.setProperty("--fit", 1);
      lastFit = 1;
      fitW = table.offsetWidth;
      fitSig = sig;
    }
    const w = fitW;
    const fit = w > avail ? Math.floor(((avail - 2) / w) * 10000) / 10000 : 1;
    if (fit !== lastFit) { table.style.setProperty("--fit", fit); lastFit = fit; }
    // Vivo・Socks・Coolcore の表も VFF と同じ倍率で表示する
    if (window.OTHER_SHEET) window.OTHER_SHEET.refitAll();
  }
  window.addEventListener("resize", fitTable);

  /* ---------- tooltip ---------- */
  const tip = $("tip");
  const showTip = (e, html) => {
    tip.innerHTML = html;
    tip.hidden = false;
    const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + w > window.innerWidth - 8) x = e.clientX - w - pad;
    if (y + h > window.innerHeight - 8) y = e.clientY - h - pad;
    tip.style.left = x + "px";
    tip.style.top = y + "px";
  };
  const hideTip = () => { tip.hidden = true; };

  /* ---------- Return 入力 (共有サーバーに保存。未設定ならこのブラウザに保存) ---------- */
  // 入力した Return の数だけ Quantity から差し引く。
  // 値は基準日ごとに保存するので、新しい在庫データに更新すると入力はリセットされる。
  // 共有モード: /api/returns (Vercel Function + Upstash Redis) に保存し、全員が同じ内容を見る。
  //   保存時は変更したマスだけを送るので、別の人が別のマスを同時に入力しても消えない。
  //   15 秒ごと (と画面に戻ったとき) に最新を読み込み、自分の未保存の入力は残したまま反映する。
  let returns = {};
  // 受領済みの返品 (オフィスで到着を確認して「受領完了」を押したもの)。これだけが Office の在庫に加算される。
  // returns (輸送中) は店舗から引くが Office には足さない。受領操作はすぐにサーバーへ保存する。
  let received = {};
  let RKEY = "returns";
  let recvBusy = false; // 受領完了・取り消しを送信中
  const RECV_KEY = () => `${RKEY}:received`;
  // Office 列には Return がない。店舗の Return はその店舗から引いて Office に足す (店舗 → オフィスへ戻る)
  // groups (列グループ): [...拠点, Store Total, Company Total]  ※Office がなければ [...店舗, Total]
  const hasOffice = () => data.officeIndex != null;
  // Return (返品) 欄は一旦使わない。戻すときは true にする (入力済みのデータは共有ストレージに残っている)
  const RETURNS_ON = false;
  const hasRet = (i) => RETURNS_ON && i !== data.officeIndex && !(data.nonStore || []).includes(i) && !(hasOffice() && i > data.stores.length);
  const rkey = (it, i) => `${it.code || `${it.model}|${it.color}|${it.size}`}@${data.stores[i]}`;
  // 入力はまず画面上だけに反映し (未保存)、「保存」ボタンで確定する
  let shared = false;      // 共有サーバーが使えるか
  let saved = {};          // 最後に保存・同期した内容
  let lastSaved = null;
  let lastSync = null;
  let serverUpdatedAt = null;
  let syncError = false;
  let saving = false;
  const API = "api/returns";
  const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
  const isDirty = () => !same(returns, saved);
  const stripOffice = (m) => {
    const out = {};
    const office = data.officeIndex != null ? `@${data.stores[data.officeIndex]}` : null;
    for (const [k, v] of Object.entries(m || {})) if (!(office && k.endsWith(office)) && Number(v) > 0) out[k] = Number(v);
    return out;
  };
  // from → to の差分 (変更・追加したマスと、消したマス)
  const diff = (from, to) => ({
    set: Object.fromEntries(Object.entries(to).filter(([k, v]) => from[k] !== v)),
    del: Object.keys(from).filter((k) => !(k in to)),
  });
  // サーバーの最新内容に、自分の未保存の変更を重ねる。画面が変わるなら true
  function mergeRemote(remote, recv) {
    if (recv) received = stripOffice(recv);
    const mine = diff(saved, returns);
    const next = { ...stripOffice(remote), ...mine.set };
    mine.del.forEach((k) => delete next[k]);
    saved = stripOffice(remote);
    lastSync = new Date();
    syncError = false;
    const changed = !same(next, returns);
    returns = next;
    return changed;
  }
  function loadLocal() {
    try { saved = stripOffice(JSON.parse(localStorage.getItem(RKEY) || "{}")); } catch (_) { saved = {}; }
    try { received = stripOffice(JSON.parse(localStorage.getItem(RECV_KEY()) || "{}")); } catch (_) { received = {}; }
    returns = { ...saved };
  }
  function saveLocal() {
    localStorage.setItem(RKEY, JSON.stringify(saved));
    localStorage.setItem(RECV_KEY(), JSON.stringify(received));
  }
  // 返品の共有データを変更する (受領完了・取り消し・Excel からの取り込み)。成功したら true
  async function postReturns(extra) {
    const r = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: RKEY, set: {}, del: [], ...extra }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    serverUpdatedAt = j.updatedAt;
    mergeRemote(j.returns, j.received);
    return true;
  }
  // Excel に直接入力されていた返品を「輸送中」として 1 度だけ登録する (既に入力があるマスはそのまま)
  async function importSeed() {
    const seed = data.returnsSeed;
    if (!seed || !seed.id) return;
    const mark = `${RKEY}:seed:${seed.id}`;
    try { if (localStorage.getItem(mark)) return; } catch (_) {}
    const set = stripOffice(seed.returns);
    try {
      if (shared) await postReturns({ seed: { id: seed.id, set } });
      else {
        for (const [k, v] of Object.entries(set)) if (!(k in saved) && !(k in received)) saved[k] = v;
        returns = { ...saved, ...diff(saved, returns).set };
        saveLocal();
      }
      try { localStorage.setItem(mark, new Date().toISOString()); } catch (_) {}
    } catch (e) { console.error(e); }
  }
  async function initReturns() {
    try {
      const r = await fetch(`${API}?key=${encodeURIComponent(RKEY)}`, { cache: "no-store" });
      const j = r.ok ? await r.json() : null;
      if (j && j.shared) {
        shared = true;
        saved = stripOffice(j.returns);
        received = stripOffice(j.received);
        returns = { ...saved };
        serverUpdatedAt = j.updatedAt;
        lastSync = new Date();
        return importSeed();
      }
    } catch (_) {}
    loadLocal(); // 共有サーバー未設定 (ローカル確認など) → このブラウザに保存
    return importSeed();
  }
  async function saveReturns() {
    if (!shared) {
      try {
        saved = { ...returns };
        saveLocal();
        lastSaved = new Date();
        return true;
      } catch (_) {
        alert(t("ret.saveFail"));
        return false;
      }
    }
    const { set, del } = diff(saved, returns);
    try {
      const r = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: RKEY, set, del }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      serverUpdatedAt = j.updatedAt;
      const changed = mergeRemote(j.returns, j.received); // 他の人が保存した分もここで反映
      lastSaved = new Date();
      if (changed) applyRemote(); else updateReturnInfo();
      return true;
    } catch (e) {
      console.error(e);
      syncError = true;
      alert(t("ret.saveFailShared"));
      return false;
    }
  }
  // 他の人の保存を定期的に取り込む
  async function pullRemote() {
    if (!shared || saving || document.hidden) return;
    try {
      const r = await fetch(`${API}?key=${encodeURIComponent(RKEY)}`, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const fresh = j.updatedAt !== serverUpdatedAt;
      serverUpdatedAt = j.updatedAt;
      const recvBefore = JSON.stringify(sortKeys(received));
      const changed = mergeRemote(j.returns, j.received) || recvBefore !== JSON.stringify(sortKeys(received));
      if (changed && fresh) {
        applyRemote();
        flashSync();
      } else updateReturnInfo();
    } catch (e) {
      syncError = true;
      updateReturnInfo();
    }
  }
  let flashTimer = null;
  function flashSync() {
    const el = $("syncState");
    el.classList.add("flash");
    el.dataset.flash = "1";
    updateReturnInfo();
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { el.classList.remove("flash"); delete el.dataset.flash; updateReturnInfo(); }, 4000);
  }
  setInterval(pullRemote, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pullRemote(); });
  function recompute(it) {
    // r = 輸送中 (店舗から引く・Office には足さない)、rc = 受領済み (店舗から引いて Office に足す)
    // Zort の数を使う拠点は Zort が実在庫なので、返品の入力で数を動かさない (Return 欄は記録として残す)
    const live = (i) => !!(data.zort && data.zort.locs.includes(data.stores[i]));
    const r = it.qty.map((_, i) => (hasRet(i) && !live(i) ? returns[rkey(it, i)] || 0 : 0));
    const rc = it.qty.map((_, i) => (hasRet(i) && !live(i) ? received[rkey(it, i)] || 0 : 0));
    it._ret = it.ret.map((x, i) => (hasRet(i) ? returns[rkey(it, i)] ?? x : null));
    it._rc = rc;
    it._adj = it.qty.map((q, i) => q - r[i] - rc[i]);
    if (data.officeIndex != null && !live(data.officeIndex)) it._adj[data.officeIndex] += sum(rc);
    it._transit = sum(r);
    it._tq = sum(it._adj) + it._transit; // Company Total (店舗 + オフィス + イベント + 返品輸送中)
    // Store Total は店舗のみ (Office と Event Asok は含めない)
    const isStore = (i) => i !== data.officeIndex && i !== data.eventIndex && !(data.nonStore || []).includes(i);
    it._st = sum(it._adj.filter((_, i) => isStore(i)));
    it._tr = sum(it._ret.filter((_, i) => isStore(i)));
  }
  const returnCount = () => Object.keys(returns).length;
  function updateReturnInfo() {
    const n = returnCount();
    const dirty = isDirty();
    $("retInfo").textContent = n ? t("ret.info", { n: fmt(n), q: fmt(sum(Object.values(returns))) }) : "";
    $("clearReturns").hidden = !n;
    const nRecv = Object.keys(received).length;
    const nSaved = Object.keys(saved).length;
    $("receiveReturns").hidden = !(nSaved || nRecv);
    $("receiveReturns").textContent = nSaved ? t("recv.btnN", { q: fmt(sum(Object.values(saved))) }) : t("recv.btn");
    $("saveReturns").disabled = !dirty;
    $("revertReturns").hidden = !dirty;
    const st = $("saveState");
    st.classList.toggle("dirty", dirty);
    const hm = (d) => d.toLocaleTimeString(window.I18N.locale, { hour: "2-digit", minute: "2-digit" });
    st.textContent = saving ? t("ret.saving") : dirty
      ? t("ret.unsaved")
      : lastSaved ? t("ret.savedAt", { t: hm(lastSaved) }) : n ? t("ret.saved") : "";
    const sy = $("syncState");
    sy.classList.toggle("shared", shared && !syncError);
    sy.classList.toggle("error", shared && syncError);
    sy.textContent = !shared ? t("sync.local")
      : syncError ? t("sync.offline")
      : sy.dataset.flash ? t("sync.pulled")
      : t("sync.shared", { t: lastSync ? hm(lastSync) : "–" });
  }
  // 他の人の入力を反映: 表を作り直さず数字だけ書き換える。
  // 入力中のマス (カーソルがあるマス) には触れないので、打ちかけの数字は消えない。
  // 絞り込み・並び順・スクロール位置・範囲選択もそのまま。
  function applyRemote() {
    data.items.forEach(recompute);
    data._grand = sum(data.items.map((x) => x._tq));
    const active = document.activeElement;
    $("tbody").querySelectorAll("tr[data-id]").forEach((tr) => {
      const it = data.items[+tr.dataset.id];
      const q = rowQty(it);
      tr.querySelectorAll("td.q").forEach((td, k) => (td.textContent = nf(q[qOrder()[k]])));
      tr.querySelector("td.tr").textContent = nf(it._tr);
      updateMos(tr, it);
      tr.querySelectorAll(".ret-in").forEach((inp) => {
        if (inp === active) return;
        const v = String(it._ret[+inp.dataset.s] ?? "");
        inp.value = v;
        inp.defaultValue = v;
      });
    });
    $("totalRow").innerHTML = totalRowHtml(totalsOf(shown));
    refreshSel();
    const rows = filtered();
    renderKpis(rows);
    renderCharts(rows);
    updateReturnInfo();
    if ($("recvDlg").open && !recvBusy) renderRecv();
  }

  function applyReturns() {
    data.items.forEach(recompute);
    data._grand = sum(data.items.map((x) => x._tq));
    render();
    updateReturnInfo();
  }

  /* ---------- filtering ---------- */
  // 見出しの ▼ フィルター (Excel のオートフィルターと同じ)
  //   text: Code / Model / Color / Size → 表示する値の Set (null = 絞り込みなし)
  //   num:  groups の番号 → { op: "gt0" | "eq0" | "range", min, max }
  const TEXT_COLS = ["code", "model", "color", "size"];
  const colFilters = { text: {}, num: {} };
  // 拠点フィルター: 非表示にする列グループ (groups の番号)。空 = 全拠点を表示
  const locHidden = new Set();
  const locShown = () => groups.map((_, g) => g).filter((g) => !locHidden.has(g));
  // 表示中の拠点 (Store Total / Company Total を除く)
  const locStores = () => locShown().filter((g) => g < data.stores.length);
  const numOk = (v, f) =>
    f.op === "gt0" ? v > 0 : f.op === "eq0" ? v === 0 :
    (f.min == null || v >= f.min) && (f.max == null || v <= f.max);
  const hasColFilters = () => Object.keys(colFilters.text).length + Object.keys(colFilters.num).length > 0 || locHidden.size > 0;

  // skip: そのフィルター自身を除いて判定する (▼ の候補一覧を作るため)
  function matches(it, skip) {
    const q = state.q.trim().toLowerCase();
    {
      for (const k of TEXT_COLS) if (`t${k}` !== skip && colFilters.text[k] && !colFilters.text[k].has(it[k])) return false;
      for (const g in colFilters.num) if (`n${g}` !== skip && !numOk(rowQty(it)[+g], colFilters.num[g])) return false;
      // 拠点を絞り込んだときは、選んだ拠点に在庫も月販もない行を隠し、在庫の条件も選んだ拠点の合計で見る
      let stockQty = it._tq;
      if (locHidden.size && skip !== "loc") {
        const ls = locStores();
        if (ls.length) {
          stockQty = sum(ls.map((g) => it._adj[g]));
          if (!ls.some((g) => it._adj[g] || (it.rate && it.rate[g]))) return false;
        }
      }
      if (state.stock === "in" && stockQty <= 0) return false;
      if (state.stock === "low" && stockQty !== 1) return false;
      if (state.stock === "out" && stockQty !== 0) return false;
      if (q && !it._search.includes(q)) return false;
      return true;
    }
  }

  function filtered() {
    let rows = data.items.filter((it) => matches(it));
    if (state.sort !== "") {
      const key = state.sort === "total" ? (it) => it._tq : state.sort === "store" ? (it) => it._st : (it) => it._adj[+state.sort];
      rows = rows.map((it, i) => [it, i]).sort((a, b) => key(b[0]) - key(a[0]) || a[1] - b[1]).map((x) => x[0]);
    }
    return rows;
  }

  /* ---------- 見出しの ▼ フィルター UI ---------- */
  const pop = $("afPop");
  let popFor = null;

  function colLabel(id) {
    if (id === "loc") return t("f.loc");
    return id[0] === "t" ? { code: "Code", model: "Model", color: "Color", size: "Size" }[id.slice(1)] : `${groups[+id.slice(1)]} Quantity`;
  }
  function filterSummary(id) {
    if (id === "loc") {
      const vals = locShown().map((g) => shortGroup(groups[g]));
      return vals.length <= 2 ? vals.join(", ") : `${vals.slice(0, 2).join(", ")} +${vals.length - 2}`;
    }
    if (id[0] === "t") {
      const set = colFilters.text[id.slice(1)];
      const vals = [...set].map((v) => v || t("af.blank"));
      return vals.length <= 2 ? vals.join(", ") : `${vals.slice(0, 2).join(", ")} +${vals.length - 2}`;
    }
    const f = colFilters.num[id.slice(1)];
    if (f.op === "gt0") return t("af.gt0");
    if (f.op === "eq0") return t("af.eq0");
    return `${f.min ?? ""} – ${f.max ?? ""}`;
  }
  function activeIds() {
    return [...(locHidden.size ? ["loc"] : []), ...Object.keys(colFilters.text).map((k) => `t${k}`), ...Object.keys(colFilters.num).map((g) => `n${g}`)];
  }

  function updateFilterUi() {
    const act = new Set(activeIds());
    document.querySelectorAll(".af, .ms").forEach((b) => b.classList.toggle("on", act.has(b.dataset.af)));
    document.querySelectorAll(".ms").forEach((b) => {
      const id = b.dataset.af;
      b.querySelector(".ms-val").textContent = act.has(id) ? filterSummary(id) : t("f.all");
      b.title = !act.has(id) ? "" : id === "loc" ? locShown().map((g) => groups[g]).join("\n")
        : [...colFilters.text[id.slice(1)]].map((v) => v || t("af.blank")).join("\n");
    });
    const box = $("activeFilters");
    if (!act.size) { box.hidden = true; box.innerHTML = ""; return; }
    box.hidden = false;
    box.innerHTML = `<span class="chips-label">${esc(t("chips.label"))}</span>` +
      [...act].map((id) => `<span class="chip"><b>${esc(colLabel(id))}</b>: ${esc(filterSummary(id))}<button type="button" data-rm="${id}" aria-label="${esc(t("af.clear"))}">×</button></span>`).join("") +
      `<button type="button" class="chip-clear" data-rm="*">${esc(t("chips.clearAll"))}</button>`;
  }
  $("activeFilters").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rm]");
    if (!b) return;
    const hadLoc = locHidden.size > 0;
    if (b.dataset.rm === "*") { colFilters.text = {}; colFilters.num = {}; locHidden.clear(); } else removeFilter(b.dataset.rm);
    if (hadLoc && !locHidden.size) renderFrame(data);
    render();
  });
  function removeFilter(id) {
    if (id === "loc") locHidden.clear();
    else if (id[0] === "t") delete colFilters.text[id.slice(1)]; else delete colFilters.num[id.slice(1)];
  }

  function closePop() { pop.hidden = true; popFor = null; }
  function openPop(btn) {
    const id = btn.dataset.af;
    if (popFor === id) return closePop();
    popFor = id;
    pop.innerHTML = id === "loc" ? locPopHtml() : id[0] === "t" ? textPopHtml(id.slice(1)) : numPopHtml(+id.slice(1));
    pop.hidden = false;
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let x = Math.min(r.left, window.innerWidth - w - 8), y = r.bottom + 4;
    if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 4);
    pop.style.left = Math.max(8, x) + "px";
    pop.style.top = y + "px";
    const first = pop.querySelector("input[type=search], input[type=radio]:checked");
    if (first) first.focus();
  }

  function textPopHtml(key) {
    const counts = new Map();
    for (const it of data.items) if (matches(it, `t${key}`)) counts.set(it[key], (counts.get(it[key]) || 0) + 1);
    // 絞り込み中の値は、他の条件で 0 件になっても一覧に残す
    const cur = colFilters.text[key];
    if (cur) cur.forEach((v) => counts.has(v) || counts.set(v, 0));
    let vals = [...counts.keys()];
    if (key === "size") vals.sort((a, b) => { const [pa, na] = sizeKey(a), [pb, nb] = sizeKey(b); return pa === pb ? na - nb : pa.localeCompare(pb); });
    else if (key !== "model") vals.sort((a, b) => (a === "") - (b === "") || a.localeCompare(b));
    return `<div class="af-head">${esc(colLabel(`t${key}`))}</div>
      <input type="search" class="af-search" placeholder="${esc(t("f.search"))}" autocomplete="off">
      <div class="af-list">
        <label class="af-all"><input type="checkbox" data-all> ${esc(t("af.selectAll"))}</label>
        ${vals.map((v) => `<label data-v="${esc(v.toLowerCase())}"><input type="checkbox" value="${esc(v)}" ${!cur || cur.has(v) ? "checked" : ""}> <span>${esc(v || t("af.blank"))}</span><em>${counts.get(v)}</em></label>`).join("")}
      </div>
      <div class="af-foot">
        <button type="button" class="ghost small" data-act="clear">${esc(t("af.clear"))}</button>
        <span></span>
        <button type="button" class="ghost small" data-act="cancel">${esc(t("af.cancel"))}</button>
        <button type="button" class="primary small" data-act="ok">OK</button>
      </div>`;
  }

  // 拠点 (列) の選択: 選んだ拠点の列だけを表示する
  function locPopHtml() {
    return `<div class="af-head">${esc(t("f.loc"))}</div>
      <div class="af-list">
        <label class="af-all"><input type="checkbox" data-all> ${esc(t("af.selectAll"))}</label>
        ${groups.map((g, i) => (hiddenAlways(i) ? "" : `<label data-v="${esc(g.toLowerCase())}"${i === data.stores.length + 1 ? ' class="af-sep"' : ""}><input type="checkbox" value="${i}" ${locHidden.has(i) ? "" : "checked"}> <span>${esc(g)}</span></label>`)).join("")}
      </div>
      <p class="af-note">${esc(t("f.locNote"))}</p>
      <div class="af-foot">
        <button type="button" class="ghost small" data-act="clear">${esc(t("af.clear"))}</button>
        <span></span>
        <button type="button" class="ghost small" data-act="cancel">${esc(t("af.cancel"))}</button>
        <button type="button" class="primary small" data-act="ok">OK</button>
      </div>`;
  }

  function numPopHtml(g) {
    const f = colFilters.num[g] || { op: "all" };
    const opt = (op, label) => `<label><input type="radio" name="afop" value="${op}" ${f.op === op ? "checked" : ""}> ${esc(label)}</label>`;
    return `<div class="af-head">${esc(colLabel(`n${g}`))}</div>
      <div class="af-num">
        ${opt("all", t("f.all"))}
        ${opt("gt0", t("af.gt0"))}
        ${opt("eq0", t("af.eq0"))}
        ${opt("range", t("af.range"))}
        <div class="af-range">
          <input type="number" data-min placeholder="${esc(t("af.min"))}" value="${f.op === "range" && f.min != null ? f.min : ""}">
          <span>–</span>
          <input type="number" data-max placeholder="${esc(t("af.max"))}" value="${f.op === "range" && f.max != null ? f.max : ""}">
        </div>
      </div>
      <div class="af-foot">
        <button type="button" class="ghost small" data-act="clear">${esc(t("af.clear"))}</button>
        <span></span>
        <button type="button" class="ghost small" data-act="cancel">${esc(t("af.cancel"))}</button>
        <button type="button" class="primary small" data-act="ok">OK</button>
      </div>`;
  }

  function syncAllBox() {
    const all = pop.querySelector("[data-all]");
    if (!all) return;
    const boxes = [...pop.querySelectorAll(".af-list label:not(.af-all):not([hidden]) input")];
    const on = boxes.filter((b) => b.checked).length;
    all.checked = on === boxes.length && on > 0;
    all.indeterminate = on > 0 && on < boxes.length;
  }

  function applyPop() {
    const id = popFor;
    if (id === "loc") {
      const boxes = [...pop.querySelectorAll(".af-list label:not(.af-all) input")];
      if (!boxes.some((b) => b.checked)) return; // 1 つも選ばないのは不可
      locHidden.clear();
      boxes.forEach((b) => b.checked || locHidden.add(+b.value));
      // 隠した拠点の数量フィルターは外す
      locHidden.forEach((g) => delete colFilters.num[g]);
      closePop();
      renderFrame(data);
      render();
      return;
    }
    if (id[0] === "t") {
      const key = id.slice(1);
      const boxes = [...pop.querySelectorAll(".af-list label:not(.af-all) input")];
      const on = boxes.filter((b) => b.checked).map((b) => b.value);
      if (on.length === boxes.length) delete colFilters.text[key];
      else colFilters.text[key] = new Set(on);
    } else {
      const g = id.slice(1);
      const op = (pop.querySelector("input[name=afop]:checked") || {}).value || "all";
      const num = (el) => (el.value.trim() === "" ? null : Number(el.value));
      const min = num(pop.querySelector("[data-min]")), max = num(pop.querySelector("[data-max]"));
      if (op === "all" || (op === "range" && min == null && max == null)) delete colFilters.num[g];
      else colFilters.num[g] = { op, min, max };
    }
    closePop();
    render();
  }

  // 見出しの ▼ と、上部のモデル・カラー・サイズ (複数選択) は同じフィルター
  document.querySelectorAll(".ms").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openPop(b); }));
  $("thead").addEventListener("click", (e) => {
    const b = e.target.closest(".af");
    if (b) { e.stopPropagation(); openPop(b); }
  });
  pop.addEventListener("input", (e) => {
    if (e.target.classList.contains("af-search")) {
      const q = e.target.value.trim().toLowerCase();
      pop.querySelectorAll(".af-list label:not(.af-all)").forEach((l) => (l.hidden = q && !l.dataset.v.includes(q)));
      syncAllBox();
    }
    if (e.target.matches("[data-min], [data-max]")) pop.querySelector("input[value=range]").checked = true;
  });
  pop.addEventListener("change", (e) => {
    if (e.target.matches("[data-all]")) {
      pop.querySelectorAll(".af-list label:not(.af-all):not([hidden]) input").forEach((b) => (b.checked = e.target.checked));
    }
    syncAllBox();
  });
  pop.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "ok") applyPop();
    else if (act.dataset.act === "cancel") closePop();
    else if (act.dataset.act === "clear") { const f = popFor; removeFilter(f); closePop(); if (f === "loc") renderFrame(data); render(); }
  });
  pop.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePop();
    if (e.key === "Enter" && !e.target.matches("button")) { e.preventDefault(); applyPop(); }
  });
  document.addEventListener("click", (e) => { if (popFor && !pop.contains(e.target) && !e.target.closest("[data-af]")) closePop(); });
  window.addEventListener("resize", closePop);
  new MutationObserver(syncAllBox).observe(pop, { childList: true });

  /* ---------- KPI ---------- */
  function renderKpis(rows) {
    const all = rows.length === data.items.length;
    const total = rows.reduce((a, it) => a + it._tq, 0);
    $("kpiTotal").textContent = fmt(total);
    $("kpiTotalNote").textContent = all
      ? (data.eventIndex != null ? t("kpi.noteOfficeEvent", { n: data.stores.length - 2 - (data.nonStore || []).length })
        : data.officeSource ? t("kpi.noteOffice", { n: data.stores.length - 1 }) : t("kpi.noteStores", { n: data.stores.length }))
      : t("kpi.noteOf", { n: fmt(data._grand) });
    $("kpiSku").textContent = fmt(rows.length);
    $("kpiSkuNote").textContent = all ? t("kpi.models", { n: uniq(data.items.map((i) => i.model)).length }) : t("kpi.skuOf", { n: fmt(data.items.length) });
    $("kpiOut").textContent = fmt(rows.filter((it) => it._tq === 0).length);
    $("kpiLow").textContent = fmt(rows.filter((it) => it._tq === 1).length);
    $("kpiOutBtn").setAttribute("aria-pressed", state.stock === "out");
    $("kpiLowBtn").setAttribute("aria-pressed", state.stock === "low");
  }

  /* ---------- charts ---------- */
  function barChart(el, entries, { active, onClick, tipFor }) {
    const max = Math.max(1, ...entries.map((e) => e.value));
    el.innerHTML = entries.map((e, i) => `
      <button type="button" class="bar-row${active === e.key ? " active" : ""}" data-i="${i}" aria-label="${esc(e.label)}: ${e.value}">
        <span class="bar-label">${esc(e.label)}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${(e.value / max) * 100}%"></span></span>
        <span class="bar-val">${fmt(e.value)}</span>
      </button>`).join("");
    el.querySelectorAll(".bar-row").forEach((b) => {
      const e = entries[+b.dataset.i];
      b.addEventListener("mousemove", (ev) => showTip(ev, tipFor(e)));
      b.addEventListener("mouseleave", hideTip);
      b.addEventListener("click", () => { hideTip(); onClick(e); });
    });
  }

  function renderCharts(rows) {
    const grand = rows.reduce((a, it) => a + it._tq, 0) || 1;
    const stores = data.stores.map((name, i) => ({
      key: String(i), label: name,
      value: rows.reduce((a, it) => a + it._adj[i], 0),
      skus: rows.filter((it) => it._adj[i] > 0).length,
    }));
    barChart($("storeChart"), stores, {
      active: state.sort,
      tipFor: (e) => `<b>${esc(e.label)}</b><br>` + t("tip.loc", { v: fmt(e.value), p: Math.round((e.value / grand) * 100), s: fmt(e.skus) }),
      onClick: (e) => { state.sort = state.sort === e.key ? "" : e.key; $("fSort").value = state.sort; render(); if (state.sort) showView("table", { scroll: true }); },
    });

    // モデル別はモデル絞り込み以外の条件を反映 (クリックで切り替えられるように)
    const byModel = new Map();
    for (const it of data.items) {
      if (colFilters.text.color && !colFilters.text.color.has(it.color)) continue;
      if (colFilters.text.size && !colFilters.text.size.has(it.size)) continue;
      const m = byModel.get(it.model) || { key: it.model, label: it.model, value: 0, skus: 0, stores: data.stores.map(() => 0) };
      m.value += it._tq;
      m.skus += 1;
      it._adj.forEach((q, i) => (m.stores[i] += q));
      byModel.set(it.model, m);
    }
    barChart($("modelChart"), [...byModel.values()].sort((a, b) => b.value - a.value), {
      active: colFilters.text.model && colFilters.text.model.size === 1 ? [...colFilters.text.model][0] : null,
      tipFor: (e) => `<b>${esc(e.label)}</b><br>` + t("tip.model", { v: fmt(e.value), s: e.skus }) + "<br>" +
        data.stores.map((s, i) => `${esc(s)}: ${fmt(e.stores[i])}`).join("<br>"),
      onClick: (e) => {
        const cur = colFilters.text.model;
        const only = cur && cur.size === 1 && cur.has(e.key);
        if (only) delete colFilters.text.model; else colFilters.text.model = new Set([e.key]);
        render();
        if (!only) showView("table", { scroll: true });
      },
    });
  }

  /* ---------- table (Excel 書式) ---------- */
  /* ---------- オフィスの在庫管理表の列 (Import / Sales / Balance / Order Import / サイズ別の販売) ---------- */
  // public/office_sheet.json (scripts/office_sheet.py)。Company Total の左に並べる。2026 年の Sales はダッシュボードの販売実績
  let OS = null;
  const INFO = [
    { k: "imp", h: "Import Total" },
    { k: "s2023", grp: "Sales", h: "2023" }, { k: "s2024", grp: "Sales", h: "2024" }, { k: "s2025", grp: "Sales", h: "2025" },
    { k: "s2026", grp: "Sales", h: "2026", title: "info.s2026" },
    { k: "st", h: "Sales Total", title: "info.st" }, { k: "bal", h: "Balance", title: "info.bal" }, { k: "oi", h: "Order Import", title: "info.oi" },
    { k: "zt", grp: "Size", h: "Sales Total", title: "info.zt" }, { k: "zp", grp: "Size", h: "%", title: "info.zp" },
  ];
  const infoOn = () => !!OS;
  const infoCols = () => (infoOn() ? INFO : []);
  const osKey = (x) => String(x || "").toLowerCase().replace("balck", "black").replace(/[^a-z0-9]/g, "");
  const infoVal = (it, k) => {
    if (k === "zt" || k === "zp") return null; // サイズ別の販売・比率は商品の行には出さず、モデル・性別ごとの「By size」の行にだけ出す
    if (k === "oi") return PO ? it._po || (it._os ? 0 : null) : it._os ? it._os[k] : null; // Order Import = ETD のファイルの数量
    return it._os ? it._os[k] : null;
  };
  const fmtInfo = (k, v) => (v == null ? "" : k === "zp" ? (typeof v === "number" ? `${v.toFixed(1)}%` : "") : nf(v));
  const infoCellsHtml = (it) => infoCols().map((c) => `<td class="c info${c.k === "s2026" ? " info-now" : ""}"${c.k === "oi" && PO && it._poLines ? ` title="${esc(poTitle(it))}"` : ""}>${fmtInfo(c.k, infoVal(it, c.k))}</td>`).join("");
  const infoTotals = (items) => Object.fromEntries(infoCols().map((c) => [c.k, c.k === "zt" || c.k === "zp" ? null : sum(items.map((it) => infoVal(it, c.k) || 0))]));
  // 列グループの表示順: [オフィスの表の列] Company Total [Order] Office・店舗… Outstanding PO
  const ctIdx = () => groups.length - 1;
  const qOrder = () => [ctIdx(), ...restG()].filter((g) => colKinds(g).includes("qty")); // 画面の Qty のマスの並び
  // マレーシア (JB・KL) の列は Central LP・Event の右に置く
  // Event の列は Central LP の右 (マレーシアの列の左隣) に置く
  const isEventG = (g) => g < data.stores.length && /^event/i.test(groups[g]);
  const restG = () => {
    const ev = groups.map((_, i) => i).filter(isEventG);
    const out = groups.map((_, i) => i).filter((i) => i !== ctIdx() && !isMyG(i) && !isEventG(i));
    const lp = data.stores.indexOf("Central LP");
    const at = lp >= 0 ? out.indexOf(lp) + 1 : data.stores.length;
    out.splice(at, 0, ...ev, ...(myIdx() >= 0 ? [myIdx(), myIdx() + 1] : []));
    return out;
  };
  // segs: 1 行分のマスを表示順に作る。info / g(列グループ) / ord を順番に呼ぶ
  const segs = (info, grp, ord) => [info(), grp(ctIdx()), ord(), ...restG().map(grp)].join("");

  function renderFrame(d) {
    const ncol = numCols();
    if (ncol !== frameCols) { hlCols.clear(); frameCols = ncol; } // 列の数が変わったら列の色付けは解除 (10 分ごとの更新では残す)
    const gcols = (g) => colKinds(g).map((k) => {
      const w = k === "qty" && isMyG(g) ? VIEW_W.myQty : k === "qty" && g >= data.stores.length ? VIEW_W.totQty : k === "qty" && colKinds(g).length === 1 ? 8.5 : VIEW_W[k]; // Qty だけの列は見出しが収まる幅
      return `<col style="width:${px(w)}px">`;
    }).join("");
    $("cols").innerHTML =
      `<col style="width:${px(VIEW_W.chk)}px">` + VIEW_TEXT.map((k) => `<col style="width:${px(VIEW_W[k])}px">`).join("") +
      segs(() => infoCols().map((c) => `<col style="width:${px(c.grp === "Sales" ? VIEW_W.infoS : VIEW_W.info)}px">`).join(""), gcols,
        () => `<col style="width:${px(VIEW_W.ord)}px"><col style="width:${px(VIEW_W.plan)}px"><col style="width:${px(VIEW_W.planPct)}px">`);
    // 店舗 (▼) と数量 (▼) の絞り込みボタンは一番右の列グループだけに出す
    const lastG = restG().filter((i) => colKinds(i).length).pop();
    // オフィスの表の見出し: 1 段目は Sales・Size をまとめ、ほかは 2 段分の高さ
    const infoH1 = () => {
      const out = [];
      infoCols().forEach((c, n, a) => {
        if (!c.grp) { out.push(`<th class="info-h" rowspan="2"${c.title ? ` title="${esc(t(c.title))}"` : ""}>${esc(c.h)}</th>`); return; }
        if (n > 0 && a[n - 1].grp === c.grp) return;
        out.push(`<th class="info-h" colspan="${a.filter((x) => x.grp === c.grp).length}">${esc(c.grp === "Size" ? t("info.size") : c.grp)}</th>`);
      });
      return out.join("");
    };
    const infoH2 = () => infoCols().filter((c) => c.grp).map((c) => `<th class="info-h${c.k === "s2026" ? " info-now" : ""}"${c.title ? ` title="${esc(t(c.title))}"` : ""}>${esc(c.h)}</th>`).join("");
    $("thead").innerHTML = `
      <tr class="title"><th colspan="${ncol}">${esc(d.title)}${groups.some((_, i) => isBft(d, i)) ? ` <span class="src-legend"><i></i>${esc(t("src.bft"))}</span>` : ""}</th></tr>
      <tr class="asof">${asofRowHtml(d)}</tr>
      <tr class="h1">
        <th rowspan="2" class="chk-h"><input type="checkbox" id="chkAll" title="${esc(t("sel.all"))}" aria-label="${esc(t("sel.all"))}"></th>
        ${["Model", "Color", "Size"].map((h, k) => `<th rowspan="2">${h}${afBtn(`t${VIEW_TEXT[k]}`, h)}</th>`).join("")}
        ${segs(infoH1, (i) => (colKinds(i).length ? `<th class="grp${i === lastG ? "" : " no-af"}${gcls(i)}${isBft(d, i) ? " bft" : ""}" colspan="${colKinds(i).length}" title="${esc(groups[i] + srcTitle(d, i))}">${esc(shortGroup(groups[i]))}${i === lastG ? afBtn("loc", t("f.loc")) : ""}</th>` : ""),
          () => `<th class="ord-h" rowspan="2" title="${esc(t("ord.title"))}">Order</th><th class="plan-h" rowspan="2" title="${esc(t("plan.projTitle"))}">${esc(t("plan.projH"))}</th><th class="plan-h" rowspan="2" title="${esc(t("plan.pctTitle"))}">${esc(t("plan.pctH"))}</th>`)}
      </tr>
      <tr class="h2">${segs(infoH2, (i) => colKinds(i).map((k) =>
        k === "qty" ? (i === lastG ? `<th class="${gcls(i).trim()}" title="Quantity">Qty${afBtn(`n${i}`, `${groups[i]} Quantity`)}</th>` : `<th class="no-af${gcls(i)}" title="Quantity">Qty</th>`)
        : k === "ret" ? `<th class="ret-h">Return</th>`
        : `<th class="${k}-h${gcls(i)}" title="${esc(t(`col.${k}.title`))}">${esc(t(`col.${k}`))}</th>`).join(""), () => "")}</tr>`;
    if (window.SYNC_HEAD) window.SYNC_HEAD($("stockTable"));
    updateFilterUi();
  }

  // 列グループの上 (As of の行) に出すラベル。例: 棚卸した店舗の上に「9/30(Before)」
  const zortLabel = () => {
    return `Zort ${window.ZORT_TIME(data.zort.fetchedAt)}`;
  };
  const groupLabels = () => {
    const out = Object.fromEntries((data.counts || []).filter((c) => c.label).map((c) => [data.stores.indexOf(c.store), c.label]));
    // Zort の数を使う拠点には棚卸の日付を出さない (表の上に Zort の読み込み時刻をまとめて出す)
    if (data.zort) data.zort.locs.forEach((l) => delete out[data.stores.indexOf(l)]);
    // マレーシアの在庫の日付 = マレーシアのダッシュボードと同じ「販売を差し引いた最終日」(salesUntil)。なければ在庫履歴の日付
    if (myIdx() >= 0 && (MY.salesUntil || MY.asof)) { const a = String(MY.salesUntil || MY.asof).replace(/^\d{4}-(\d\d)-(\d\d)/, (_, m, d) => `${+m}/${+d}`); out[myIdx()] = `MY ${a.split(" ")[0]}`; out[myIdx() + 1] = `MY ${a.split(" ")[0]}`; }
    return out;
  };
  // As of の行: ラベルのある列グループの上だけ別のマスにし、残りは As of の文言のマスにまとめる
  function asofRowHtml(d) {
    const labels = groupLabels();
    const cells = [];
    let span = 1 + VIEW_TEXT.length + infoCols().length, first = true; // 1 = チェックボックスの列
    const flush = () => {
      if (!span) return;
      cells.push(`<th colspan="${span}">${first && !d.zort ? esc(d.asOf) : ""}</th>`);
      first = false;
      span = 0;
    };
    const addG = (g) => {
      const n = colKinds(g).length;
      if (!n) return;
      if (labels[g] == null) { span += n; return; }
      flush();
      first = false;
      cells.push(`<th class="grp-label" colspan="${n}">${esc(labels[g])}</th>`);
    };
    addG(ctIdx());
    span += 3; // Order 列 + 発注後の在庫・比率の列
    restG().forEach(addG);
    flush();
    return cells.join("");
  }

  const afBtn = (id, label) =>
    `<button type="button" class="af" data-af="${id}" aria-haspopup="dialog" aria-label="${esc(label)} ${esc(t("af.title"))}"><svg viewBox="0 0 10 10" aria-hidden="true"><path class="af-arrow" d="M2 3.5h6L5 7z"/><path class="af-funnel" d="M1.5 2h7L6 5.2V8.5L4 7.5V5.2z"/></svg></button>`;

  // 月平均販売・在庫月数: 販売データのある店舗 (店頭販売)、Office (オンライン販売)、
  // Store Total (店舗の合計)、Company Total (オンライン + イベント + 店舗) に付ける (Event Asok には付けない)
  let showRate = true;
  try { showRate = localStorage.getItem("showRate") !== "0"; } catch (_) {}
  const rateStores = () => (data.salesRate && showRate ? data.stores.map((s, i) => (s in data.salesRate.months ? i : -1)).filter((i) => i >= 0) : []);
  const hasRate = (g) => rateStores().includes(g) || (rateStores().length > 0 && hasOffice() && g >= data.stores.length && g !== poIdx() && !isMyG(g));
  const rowRate = (it, g) => {
    const r = (i) => (it.rate ? it.rate[i] || 0 : 0);
    if (g < data.stores.length) return it.rate ? it.rate[g] : null;
    if (g === data.stores.length) return sum(rateStores().filter((i) => i !== data.officeIndex).map(r)); // Store Total
    return sum(rateStores().map(r)) + (it.rateEvent || 0); // Company Total
  };
  const mos = (q, r) => (r ? q / r : null); // 在庫月数 = 在庫 ÷ 月平均販売
  const fmtRate = (v) => (v == null ? "" : v === 0 ? "-" : v.toFixed(1)); // 小数第 2 位を四捨五入
  const fmtMos = (v) => (v == null ? "" : v <= 0 ? (v === 0 ? "-" : `(${Math.abs(v).toFixed(1)})`) : v.toFixed(1));
  // 今年の販売 (Office = オンライン販売のみ): 月販 × 対象月数 を四捨五入 (元の販売明細の合計を月販の丸めから復元した値)
  const officeMonths = () => {
    const oi = data.officeIndex;
    if (oi == null || !data.salesRate) return 0;
    const m = data.salesRate.months[data.stores[oi]];
    return m ? m[2] : 0;
  };
  const hasSalesTotal = (g) => g === data.officeIndex && hasRate(g) && officeMonths() > 0;
  const rowSalesTotal = (it) => {
    const oi = data.officeIndex;
    const n = officeMonths();
    if (oi == null || !n || !it.rate) return null;
    return Math.round((it.rate[oi] || 0) * n);
  };
  // 列グループごとの列の並び: [月平均販売] [今年の販売 (Office のみ)] Quantity [在庫月数] [Return]
  // Store Total の列は出さない
  const hiddenAlways = (g) => hasOffice() && g === data.stores.length;
  // 「Details」: Pathwild から右 (主要 6 拠点と Company Total 以外) はボタンを押したときだけ表示する
  const MAIN_LOCS = ["Office", "Paradise Park", "K Village", "Central CL (Department)", "Siam Discovery", "Central LP", "JB", "KL"];
  let showDetails = false;
  try { showDetails = localStorage.getItem("showDetails") === "1"; } catch (_) {}
  const isDetailG = (g) => hasOffice() && g !== groups.length - 1 && !MAIN_LOCS.includes(groups[g]) && !/^event/i.test(groups[g]); // Event は在庫があるときだけ表示 (emptyEvent)
  // Event 1・2 などのイベント倉庫は、在庫 (マイナスを含む) が 1 足もなければ列を出さない
  const emptyEvent = (g) => g < data.stores.length && /^event/i.test(groups[g]) && !data.items.some((it) => it.qty[g]);
  const colKinds = (g) => locHidden.has(g) || hiddenAlways(g) || emptyEvent(g) || (!showDetails && isDetailG(g)) ? [] : [...(hasRate(g) ? ["rate"] : []), ...(hasSalesTotal(g) ? ["sales"] : []), "qty", ...(hasRate(g) ? ["mos"] : []), ...(hasRet(g) ? ["ret"] : [])];
  const numCols = () => 1 + VIEW_TEXT.length + infoCols().length + sum(groups.map((_, i) => colKinds(i).length)) + 3; // +3 = Order・発注後の在庫・比率

  // 1 行分の Quantity / Return を groups の並びで返す
  // Outstanding PO (発注済み・未入荷) は Store Total と Company Total の間の列。Company Total には含めない
  let PO = null; // public/outstanding_po.json
  const poIdx = () => (PO && hasOffice() ? data.stores.length + 1 : -1);
  // マレーシアの在庫 (/api/malaysia): JB (倉庫) と KL (イベント分)。Company Total には含めない
  let MY = null;
  const myIdx = () => (MY && hasOffice() ? data.stores.length + 1 + (PO ? 1 : 0) : -1);
  const isMyG = (g) => myIdx() >= 0 && (g === myIdx() || g === myIdx() + 1);
  // BFT の Zort から在庫を読んでいる拠点の列 (見出しの色を変える)
  const accOf = (d, g) => (d && d.zortAcc && g < (d.stores || []).length && d.zortAcc[groups[g]]) || [];
  const isBft = (d, g) => accOf(d, g).includes("BFT");
  const srcTitle = (d, g) => (accOf(d, g).length ? `\nZort: ${accOf(d, g).join(" + ")}` : "");
  const gcls = (g) => (g === groups.length - 1 ? " ct" : g === poIdx() ? " po" : isMyG(g) ? " my" : ""); // Company Total などの列は色を変える
  const poTitle = (it) => (it._poLines ? it._poLines.map((l) => `${l.po}  ${l.qty} (EX/F ${l.etd}${l.arrival ? ` / ${l.arrival}` : ""})`).join("\n") : "");
  const rowQty = (it) => (hasOffice() ? [...it._adj, it._st, ...(PO ? [it._po || 0] : []), ...(MY ? [it._jb || 0, it._kl || 0] : []), it._tq] : [...it._adj, it._tq]);
  const rowRet = (it) => (hasOffice() ? [...it._ret, it._tr, ...(PO ? [null] : []), ...(MY ? [null, null] : []), null] : [...it._ret, it._tr]);

  function totalsOf(items) {
    const qty = groups.map((_, g) => sum(items.map((it) => rowQty(it)[g])));
    const ret = groups.map((_, g) => sum(items.map((it) => rowRet(it)[g])));
    const rate = groups.map((_, g) => (hasRate(g) ? sum(items.map((it) => rowRate(it, g))) : null));
    const sales = groups.map((_, g) => (hasSalesTotal(g) ? sum(items.map((it) => rowSalesTotal(it) || 0)) : null));
    return { qty, ret, rate, sales, order: ordTotal(items), info: infoTotals(items) };
  }

  const totalRowHtml = (tot) => `<td class="chk"></td><td>Total</td><td></td><td></td>
      ${segs(() => infoCols().map((c) => `<td class="c info">${fmtInfo(c.k, tot.info[c.k])}</td>`).join(""), (i) => colKinds(i).map((k) =>
        k === "qty" ? `<td class="c${gcls(i)}">${nf(tot.qty[i])}</td>`
        : k === "ret" ? `<td class="c">${nf(tot.ret[i])}</td>`
        : k === "rate" ? `<td class="c rate${gcls(i)}">${fmtRate(tot.rate[i])}</td>`
        : k === "sales" ? `<td class="c sales${gcls(i)}">${nf(tot.sales[i])}</td>`
        : `<td class="c mos${gcls(i)}">${fmtMos(mos(tot.qty[i], tot.rate[i]))}</td>`).join(""),
        () => `<td class="c ord-t" id="ordTot">${nf(tot.order)}</td><td class="c plan-tot"></td><td class="c plan-pct"></td>`)}`;

  // Return で在庫が変わったときに在庫月数を更新
  function updateMos(tr, it) {
    const q = rowQty(it);
    tr.querySelectorAll("td.mos").forEach((td) => {
      const g = +td.dataset.g;
      td.textContent = fmtMos(mos(q[g], rowRate(it, g)));
    });
  }

  let shown = []; // 表示中の行 (Total 行の再計算用)
  function renderTable(items) {
    shown = items;
    const all = items.length === data.items.length;
    const rows = items.map((it) => `<tr data-id="${it._id}" data-pk="${esc(planKey(it))}"${rowSel.has(it._id) ? ' class="rsel"' : ""}>
        <td class="chk"><input type="checkbox" class="row-chk"${rowSel.has(it._id) ? " checked" : ""} aria-label="${esc(`${it.model} ${it.color} ${it.size}`)}"></td><td class="mdl" data-model="${esc(it.model)}" title="${esc(`${it.code || ""}\n${t("mh.click")}`)}">${esc(shortModel(it.model))}</td><td title="${esc(it.color)}">${esc(it.color)}</td><td class="c">${esc(it.size)}</td>
        ${((q_) => segs(() => infoCellsHtml(it), (g) => {
          const q = q_[g];
          const tot = g >= data.stores.length;
          return colKinds(g).map((k) => {
            if (k === "qty") return `<td class="c q${tot ? " b" : ` ${q < 0 ? "lvn" : q === 0 ? "lv0" : q === 1 ? "lv1" : "lv2"}`}${isHl(it, g, "qty") ? " hl" : ""}${gcls(g)}" data-g="${g}"${g === poIdx() && it._poLines ? ` title="${esc(poTitle(it))}"` : ""}>${nf(q)}</td>`;
            if (k === "rate") return `<td class="c rate${gcls(g)}">${fmtRate(rowRate(it, g))}</td>`;
            if (k === "sales") return `<td class="c sales${gcls(g)}">${nf(rowSalesTotal(it))}</td>`;
            if (k === "mos") return `<td class="c mos${gcls(g)}" data-g="${g}">${fmtMos(mos(q, rowRate(it, g)))}</td>`;
            if (tot) return `<td class="c b tr">${nf(it._tr)}</td>`;
            return `<td class="c ret${isHl(it, g, "ret") ? " hl" : ""}"><input class="ret-in" type="text" inputmode="numeric" autocomplete="off" data-s="${g}" value="${it._ret[g] ?? ""}" aria-label="${esc(data.stores[g])} Return"${it._rc[g] ? ` title="${esc(t("recv.cellTitle", { q: it._rc[g] }))}"` : ""}></td>`;
          }).join("");
        }, () => ordCellHtml(it) + `<td class="c plan-tot"></td><td class="c plan-pct"></td>`))(rowQty(it))}
      </tr>`);
    if (!items.length) rows.push(`<tr><td class="empty" colspan="${numCols()}">${esc(t("empty"))}</td></tr>`);
    // モデル・性別のまとまり (例: V-Run のメンズ) が終わるごとに、サイズ別の販売合計と比率の合計 (100%) の行を入れる (オフィスの表の CD・CE 列の Total と同じ)
    // モデル順の並び (並べ替えなし) のときだけ
    if (infoOn() && !state.sort && items.length) {
      const out = [];
      const SHOW_SIZE_ROWS = false;
      const gOf = (x) => String(x.size)[0];
      const subRows = (it) => {
        const mk = osKey(it.model);
        return [gOf(it)].map((gd) => {
          const ent = Object.entries(OS.sizeTable).filter(([k]) => k.startsWith(`${mk}|${gd}`));
          if (!ent.length) return "";
          const zt = sum(ent.map(([, v]) => v.t || 0));
          const label = gd === "M" ? "Men" : gd === "W" ? "Women" : gd === "U" ? "Unisex" : gd;
          const line = (cls, color, size, t_, p_) => `<tr class="${cls}"><td class="chk"></td><td>${esc(shortModel(it.model))}</td><td>${esc(color)}</td><td class="c">${esc(size)}</td>
            ${segs(() => infoCols().map((c) => `<td class="c info">${c.k === "zt" ? nf(t_) : c.k === "zp" ? p_ : ""}</td>`).join(""),
              (g) => colKinds(g).map(() => `<td class="${gcls(g).trim()}"></td>`).join(""), () => `<td class="ord"></td><td></td><td></td>`)}</tr>`;
          // サイズごとの販売合計と比率 (オフィスの表の CD・CE 列) → 最後に合計 100%
          const sizes = ent.map(([k, v]) => [k.split("|")[1], v]).sort((x, y) => sizeKey(x[0])[1] - sizeKey(y[0])[1]);
          return sizes.map(([sz, v], n) => line("sub sz", n === 0 ? `By size (${label})` : "", sz, v.t || 0, typeof v.p === "number" ? `${v.p.toFixed(1)}%` : "")).join("")
            + line("sub", `Total (${label})`, "", zt, "100.0%");
        }).join("");
      };
      // モデル・性別・カラーのまとまりの先頭に「発注数量」の入力行
      const planRow = (it) => `<tr class="plan" data-pk="${esc(planKey(it))}"><td class="chk"></td><td>${esc(shortModel(it.model))}</td><td title="${esc(it.color)}">${esc(it.color)}</td><td class="c plan-lb">${esc(t("plan.label"))}</td>
        ${segs(() => infoCols().map(() => `<td class="info"></td>`).join(""), (g) => colKinds(g).map(() => `<td class="${gcls(g).trim()}"></td>`).join(""),
          () => `<td class="c ord plan-cell"><input class="plan-in" type="text" inputmode="numeric" autocomplete="off" placeholder="${esc(t("plan.ph"))}" title="${esc(t("plan.title"))}" value="${planQty[planKey(it)] || ""}" aria-label="${esc(`${it.model} ${it.color}`)} ${esc(t("plan.label"))}"><button type="button" class="plan-ok" title="${esc(t("plan.title"))}">OK</button></td><td class="c plan-tot b"></td><td class="c plan-pct"></td>`)}</tr>`;
      items.forEach((it, n) => {
        if (n === 0 || planKey(items[n - 1]) !== planKey(it)) out.push(planRow(it));
        out.push(rows[n]);
        // サイズ別の販売・比率の行 (By size / Total) は出さない: 比率は Order の右の「在庫比率/販売比率」の列に出している (2026/12)
        if (SHOW_SIZE_ROWS && (n === items.length - 1 || osKey(items[n + 1].model) !== osKey(it.model) || gOf(items[n + 1]) !== gOf(it))) out.push(subRows(it));
      });
      rows.splice(0, rows.length, ...out);
    }

    // 表示中の行の合計 (絞り込み・返品入力がなければ Excel の Total 行と同じ値)
    rows.push(`<tr class="total" id="totalRow">${totalRowHtml(totalsOf(items))}</tr>`);
    $("tbody").innerHTML = rows.join("");
    planRefreshAll();
    sel = null;
    refreshSel();
    updateRowBar();
    paintCols();
    $("rowCount").textContent = all ? t("count.all", { n: fmt(data.items.length) }) : t("count.of", { n: fmt(data.items.length), m: fmt(items.length) });
  }

  // Return セルの入力 → Quantity・Total・サマリー・グラフを更新
  function commitReturn(input) {
    const tr = input.closest("tr");
    const it = data.items[+tr.dataset.id];
    const i = +input.dataset.s;
    const raw = input.value.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    const key = rkey(it, i);
    if (raw === "" || raw === "0") {
      delete returns[key];
    } else if (/^\d+$/.test(raw)) {
      returns[key] = parseInt(raw, 10);
    } else {
      input.value = returns[key] ?? it.ret[i] ?? "";
      input.classList.add("invalid");
      setTimeout(() => input.classList.remove("invalid"), 800);
      return;
    }
    recompute(it);
    input.value = it._ret[i] ?? "";
    input.defaultValue = input.value;
    const q = rowQty(it);
    tr.querySelectorAll("td.q").forEach((td, k) => (td.textContent = nf(q[qOrder()[k]])));
    tr.querySelector("td.tr").textContent = nf(it._tr);
    updateMos(tr, it);
    $("totalRow").innerHTML = totalRowHtml(totalsOf(shown));
    data._grand = sum(data.items.map((x) => x._tq));
    const rows = filtered();
    renderKpis(rows);
    renderCharts(rows);
    updateReturnInfo();
  }
  $("tbody").addEventListener("change", (e) => { if (e.target.classList.contains("ret-in")) { commitReturn(e.target); refreshSel(); } });
  // 入力せずにマスを離れたとき、入力中に届いた他の人の値があれば表示をそろえる
  $("tbody").addEventListener("focusout", (e) => {
    const inp = e.target;
    if (!inp.classList.contains("ret-in") || inp.value !== inp.defaultValue) return;
    const it = data.items[+inp.closest("tr").dataset.id];
    const v = String(it._ret[+inp.dataset.s] ?? "");
    inp.value = v;
    inp.defaultValue = v;
  });

  /* ---------- 範囲選択 → 合計 (Excel のステータスバーと同じ) ---------- */
  // 選択範囲は tbody の行番号 × セル番号 の長方形で持つ
  let sel = null;       // { r0, c0, r1, c1 }  (anchor = r0,c0)
  let dragging = false;
  let scrollTimer = null;
  const bodyRows = () => $("tbody").rows;
  const cellAt = (el) => {
    const td = el && el.closest && el.closest("#tbody td");
    if (!td || td.classList.contains("empty")) return null;
    return { r: td.parentElement.sectionRowIndex, c: td.cellIndex };
  };
  const cellValue = (td) => {
    if (td.classList.contains("chk")) return null;
    const input = td.querySelector("input");
    const raw = (input ? input.value : td.textContent).trim().replace(/,/g, "");
    if (raw === "") return null;
    if (raw === "-") return 0;
    const m = /^\((\d+(?:\.\d+)?)\)$/.exec(raw);
    if (m) return -Number(m[1]);
    return /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : null;
  };
  function selRange() {
    return { r0: Math.min(sel.r0, sel.r1), r1: Math.max(sel.r0, sel.r1), c0: Math.min(sel.c0, sel.c1), c1: Math.max(sel.c0, sel.c1) };
  }
  function refreshSel() {
    document.querySelectorAll("#tbody td.sel").forEach((td) => td.classList.remove("sel", "sel-t", "sel-b", "sel-l", "sel-r"));
    const bar = $("selBar");
    if (!sel) { bar.hidden = true; return; }
    const { r0, r1, c0, c1 } = selRange();
    const rows = bodyRows();
    let total = 0, nums = 0, cells = 0, filled = 0;
    for (let r = r0; r <= r1 && r < rows.length; r++) {
      for (let c = c0; c <= c1; c++) {
        const td = rows[r].cells[c];
        if (!td || td.classList.contains("chk")) continue;
        cells++;
        td.classList.add("sel");
        if (r === r0) td.classList.add("sel-t");
        if (r === r1) td.classList.add("sel-b");
        if (c === c0) td.classList.add("sel-l");
        if (c === c1) td.classList.add("sel-r");
        const v = cellValue(td);
        if (v != null) { total += v; nums++; }
        // データの個数 (Excel と同じく、空欄でないマスを数える。文字のマスも含む)
        const input = td.querySelector("input");
        if ((input ? input.value : td.textContent).trim() !== "") filled++;
      }
    }
    if (cells <= 1 && !dragging) { bar.hidden = true; return; } // 1 マスだけのクリックでは出さない
    bar.hidden = false;
    // 数値のマスがあるときだけ 合計・平均・数値の個数 を出す (Excel のステータスバーと同じ)
    document.querySelectorAll("#selBar .sel-num").forEach((el) => (el.hidden = !nums));
    $("selSum").textContent = fmt(total);
    $("selAvg").textContent = nums ? (Math.round((total / nums) * 10) / 10).toLocaleString("en-US") : "–";
    $("selCount").textContent = fmt(nums);
    $("selFilled").textContent = fmt(filled);
    $("selRows").textContent = fmt(r1 - r0 + 1);
    $("selSize").textContent = `${r1 - r0 + 1} × ${c1 - c0 + 1}`;
  }
  function clearSel() { sel = null; refreshSel(); }

  $("tbody").addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    // Return 欄は通常クリックで入力、Shift+クリックなら範囲選択を広げる
    if (e.target.closest("input, button") && !(e.shiftKey && sel)) return;
    const p = cellAt(e.target);
    if (!p) return;
    e.preventDefault(); // 文字の選択をしない
    if (document.activeElement && document.activeElement.matches(".ret-in, .ord-in")) document.activeElement.blur();
    if (e.shiftKey && sel) { sel.r1 = p.r; sel.c1 = p.c; }
    else sel = { r0: p.r, c0: p.c, r1: p.r, c1: p.c };
    dragging = true;
    document.body.classList.add("selecting");
    refreshSel();
  });
  let lastPt = null;
  function dragTo(x, y) {
    const p = cellAt(document.elementFromPoint(x, y));
    if (p && (p.r !== sel.r1 || p.c !== sel.c1)) { sel.r1 = p.r; sel.c1 = p.c; refreshSel(); }
  }
  document.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    lastPt = { x: e.clientX, y: e.clientY };
    dragTo(e.clientX, e.clientY);
    // 画面の端までドラッグしたら自動でスクロール
    const edge = 40;
    const dy = e.clientY < edge ? -20 : e.clientY > window.innerHeight - edge ? 20 : 0;
    clearInterval(scrollTimer);
    if (dy) scrollTimer = setInterval(() => { window.scrollBy(0, dy); if (lastPt) dragTo(lastPt.x, lastPt.y); }, 30);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    clearInterval(scrollTimer);
    document.body.classList.remove("selecting");
    refreshSel();
  };
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
  document.addEventListener("pointerdown", (e) => {
    if (sel && !e.target.closest("#tbody") && !e.target.closest("#selBar")) clearSel();
  });
  document.addEventListener("keydown", (e) => {
    if (!sel) return;
    if (e.key === "Escape") clearSel();
    // Ctrl+C / ⌘+C で選択範囲をコピー (Excel に貼り付けられるタブ区切り)
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && !window.getSelection().toString() && !e.target.closest("input")) {
      const { r0, r1, c0, c1 } = selRange();
      const rows = bodyRows();
      const lines = [];
      for (let r = r0; r <= r1 && r < rows.length; r++) {
        const vals = [];
        for (let c = c0; c <= c1; c++) {
          const td = rows[r].cells[c];
          if (!td || td.classList.contains("chk")) continue;
          const v = cellValue(td);
          vals.push(v != null ? v : (td.querySelector("input") ? td.querySelector("input").value : td.textContent.trim()));
        }
        lines.push(vals.join("\t"));
      }
      navigator.clipboard && navigator.clipboard.writeText(lines.join("\n")).then(() => {
        const b = $("selBar");
        b.classList.add("copied");
        setTimeout(() => b.classList.remove("copied"), 700);
      }).catch(() => {});
      e.preventDefault();
    }
  });
  $("selClose").addEventListener("click", clearSel);

  $("tbody").addEventListener("focusin", (e) => { if (e.target.classList.contains("ret-in")) e.target.select(); });
  // Enter / ↑↓ で上下のセルへ移動 (Excel と同じ操作感)
  $("tbody").addEventListener("keydown", (e) => {
    const input = e.target;
    if (!input.classList.contains("ret-in")) return;
    let dir = 0;
    if (e.key === "Enter" || e.key === "ArrowDown") dir = e.shiftKey && e.key === "Enter" ? -1 : 1;
    else if (e.key === "ArrowUp") dir = -1;
    else if (e.key === "Escape") { input.value = input.defaultValue; input.blur(); return; }
    if (!dir) return;
    e.preventDefault();
    let tr = input.closest("tr");
    do { tr = dir > 0 ? tr.nextElementSibling : tr.previousElementSibling; } while (tr && !tr.dataset.id);
    const next = tr && tr.querySelector(`.ret-in[data-s="${input.dataset.s}"]`);
    if (next) next.focus(); else input.blur();
  });

  $("clearReturns").addEventListener("click", () => {
    if (!confirm(t(shared ? "ret.confirmClearShared" : "ret.confirmClear", { n: returnCount() }))) return;
    returns = {};
    applyReturns(); // 消去も「保存」を押すまで確定しない
  });

  $("saveReturns").addEventListener("click", async () => {
    if (saving) return;
    const active = document.activeElement;
    if (active && active.classList.contains("ret-in")) active.blur(); // 入力中の値を確定してから保存
    saving = true;
    $("saveReturns").disabled = true;
    updateReturnInfo();
    try { await saveReturns(); } finally { saving = false; updateReturnInfo(); }
  });
  $("revertReturns").addEventListener("click", () => {
    if (!confirm(t("ret.confirmRevert"))) return;
    returns = { ...saved };
    applyReturns();
  });
  /* ---------- Order (発注数): 誰でも入力でき、保存すると同じ URL を開いている全員の画面に反映 ---------- */
  // 共有モード: /api/orders (Upstash Redis)。保存は変更したマスだけを送るので、別の人の入力は消えない。
  // 15 秒ごと (と画面に戻ったとき) に最新を読み込み、自分の未保存の入力は残したまま反映する。
  // 「確定」: 保存済みの Order を確定履歴に残し、入力欄を空にする。
  // 共有サーバーが使えないとき (ローカル確認など) はこのブラウザに保存する。
  const OAPI = "api/orders";
  const okey = (it) => it.code || `${it.model}|${it.color}|${it.size}`;
  let orders = {}, ordSaved = {}, ordHistory = [];
  let ordShared = false, ordUpdatedAt = null, ordLastSync = null, ordLastSaved = null;
  let ordErr = false, ordBusy = false, ordFlash = false, ordFlashTimer = null;
  const ordDirty = () => !same(orders, ordSaved);
  const ordDiff = () => {
    const set = {}, del = [];
    for (const [k, v] of Object.entries(orders)) if (ordSaved[k] !== v) set[k] = v;
    for (const k of Object.keys(ordSaved)) if (!(k in orders)) del.push(k);
    return { set, del };
  };
  const ordClean = (m) => Object.fromEntries(Object.entries(m || {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  const OLOCAL = "orders:local";
  const ordLoadLocal = () => {
    try {
      const j = JSON.parse(localStorage.getItem(OLOCAL) || "{}");
      ordSaved = ordClean(j.draft);
      ordHistory = Array.isArray(j.confirmed) ? j.confirmed : [];
      ordUpdatedAt = j.updatedAt || null;
    } catch (_) {}
    orders = { ...ordSaved };
  };
  const ordSaveLocal = () => localStorage.setItem(OLOCAL, JSON.stringify({ draft: ordSaved, confirmed: ordHistory, updatedAt: ordUpdatedAt }));

  // サーバーの最新を取り込む。自分が変更してまだ保存していないマスは自分の値のまま残す
  function ordMerge(j) {
    const remote = ordClean(j.draft);
    const mine = ordDiff();
    const next = { ...remote };
    for (const [k, v] of Object.entries(mine.set)) next[k] = v;
    for (const k of mine.del) delete next[k];
    const changed = !same(next, orders) || (j.confirmed || []).length !== ordHistory.length;
    orders = next;
    ordSaved = remote;
    ordHistory = j.confirmed || [];
    ordUpdatedAt = j.updatedAt || null;
    ordLastSync = new Date();
    ordErr = false;
    return changed;
  }
  // 入力のバックアップ (このブラウザ): 保存前に通信が切れたり画面を閉じたりしても、次に開いたときに戻す
  const OBACKUP = "orders:backup";
  const ordBackup = () => {
    try {
      if (ordDirty()) localStorage.setItem(OBACKUP, JSON.stringify({ at: new Date().toISOString(), ...ordDiff() }));
      else localStorage.removeItem(OBACKUP);
    } catch (_) {}
  };
  const ordRestoreBackup = () => {
    try {
      const b = JSON.parse(localStorage.getItem(OBACKUP) || "null");
      if (!b) return;
      for (const [k, v] of Object.entries(b.set || {})) if (Number(v) > 0) orders[k] = Number(v);
      for (const k of b.del || []) delete orders[k];
    } catch (_) {}
  };
  async function initOrders() {
    try {
      const r = await fetch(OAPI, { cache: "no-store" });
      const j = r.ok ? await r.json() : null;
      if (j && j.shared) { ordShared = true; ordMerge(j); ordRestoreBackup(); return; }
    } catch (_) {}
    ordLoadLocal();
    ordRestoreBackup();
  }
  // 自動保存: 変更から 1.5 秒たったら保存する (失敗したら 20 秒ごとにやり直す)。画面を閉じる・切り替えるときもすぐ保存
  let autoTimer = null;
  const autoSave = async () => {
    clearTimeout(autoTimer);
    autoTimer = null;
    if (!ordDirty()) return;
    if (ordBusy) { autoTimer = setTimeout(autoSave, 1500); return; }
    const a = document.activeElement;
    // 入力中のマスの数は、確定してから保存する (打ちかけの数は保存しない)
    if (a && a.classList && a.classList.contains("ord-in") && a.value !== a.defaultValue) { autoTimer = setTimeout(autoSave, 1500); return; }
    ordBusy = true;
    updateOrderInfo();
    const ok = await saveOrders(true);
    ordBusy = false;
    if (ok) { applyOrders(); ordBackup(); }
    else { updateOrderInfo(); autoTimer = setTimeout(autoSave, 20000); }
  };
  const scheduleAutoSave = () => { ordBackup(); if (!autoTimer) autoTimer = setTimeout(autoSave, 1500); };
  document.addEventListener("visibilitychange", () => { if (document.hidden && ordDirty()) autoSave(); });
  window.addEventListener("pagehide", () => { if (ordDirty()) { ordBackup(); autoSave(); } });
  async function ordPost(body) {
    const r = await fetch(OAPI, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  async function saveOrders(quiet) {
    if (!ordShared) {
      try {
        ordSaved = { ...orders };
        ordUpdatedAt = new Date().toISOString();
        ordSaveLocal();
        ordLastSaved = new Date();
        return true;
      } catch (_) { if (!quiet) alert(t("ord.saveFail")); return false; }
    }
    try {
      const sent = { ...orders };
      const j = await ordPost(ordDiff());
      ordSaved = ordClean(j.draft);
      // 通信中に打った数は残す
      const next = { ...ordSaved };
      for (const k of new Set([...Object.keys(sent), ...Object.keys(orders)])) {
        if (orders[k] === sent[k]) continue;
        if (orders[k]) next[k] = orders[k]; else delete next[k];
      }
      orders = next;
      ordHistory = j.confirmed || [];
      ordUpdatedAt = j.updatedAt;
      ordLastSaved = ordLastSync = new Date();
      ordErr = false;
      return true;
    } catch (e) {
      console.error(e);
      ordErr = true;
      if (!quiet) alert(t("ord.saveFail"));
      return false;
    }
  }
  async function pullOrders() {
    if (!ordShared || ordBusy || document.hidden || !data) return;
    try {
      const r = await fetch(OAPI, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const fresh = j.updatedAt !== ordUpdatedAt;
      if (ordMerge(j) && fresh) {
        applyOrders();
        ordFlash = true;
        clearTimeout(ordFlashTimer);
        ordFlashTimer = setTimeout(() => { ordFlash = false; updateOrderInfo(); }, 4000);
      }
      updateOrderInfo();
    } catch (_) { ordErr = true; updateOrderInfo(); }
  }
  setInterval(pullOrders, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pullOrders(); });

  const ordTotal = (items) => sum(items.map((it) => orders[okey(it)] || 0));

  /* ---------- 発注の計画: 発注後の在庫 (在庫 + 発注残 + 新規) とサイズ比率、合計数量からの自動割り振り ---------- */
  // まとまり = モデル × 性別 × カラー。目標の比率 = 販売のサイズ比率 (By size の %。モデル・サイズごと)
  const planKey = (it) => `${osKey(it.model)}|${String(it.size)[0]}|${osKey(it.color)}`;
  const planQty = (() => { try { return JSON.parse(localStorage.getItem("planQty") || "{}") || {}; } catch (_) { return {}; } })(); // まとまり → 入力した合計数量 (このブラウザに残す)
  const savePlanQty = () => { try { localStorage.setItem("planQty", JSON.stringify(planQty)); } catch (_) {} };
  let tolPct = 2, tolQty = 0;
  try { const v = JSON.parse(localStorage.getItem("planTol") || "null"); if (v) { tolPct = +v.pct || 0; tolQty = +v.qty || 0; } } catch (_) {}
  const targetOf = (it) => { const z = OS && OS.sizeTable[`${osKey(it.model)}|${it.size}`]; return z && typeof z.p === "number" ? z.p : 0; };
  const stockOf = (it) => (it._tq || 0) + (it._po || 0); // 在庫 (Company Total) + 発注残 (Outstanding PO)
  const parseQ = (v) => { const n = parseInt(String(v || "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)), 10); return Number.isFinite(n) && n > 0 ? n : 0; };
  // 1 つのまとまりの行 (表示中の行) と、入力中の数 (確定前も含む)
  function planRows(pk) {
    return [...$("tbody").querySelectorAll(`tr[data-id][data-pk="${CSS.escape(pk)}"]`)].map((tr) => {
      const it = data.items[+tr.dataset.id];
      const inp = tr.querySelector(".ord-in");
      return { tr, it, o: inp ? parseQ(inp.value) : orders[okey(it)] || 0 };
    });
  }
  function planRefresh(pk) {
    const rs = planRows(pk);
    if (!rs.length) return;
    const fin = rs.map((r) => stockOf(r.it) + r.o);
    const tot = sum(fin.map((v) => Math.max(0, v)));
    const ps = rs.map((r) => targetOf(r.it));
    const pt = sum(ps);
    let maxd = 0;
    rs.forEach((r, i) => {
      const share = tot ? (Math.max(0, fin[i]) / tot) * 100 : 0;
      const target = pt ? (ps[i] / pt) * 100 : null;
      const d = target == null ? 0 : Math.abs(share - target);
      if (target != null && (ps[i] > 0 || fin[i] > 0)) maxd = Math.max(maxd, d);
      r.tr.querySelector("td.plan-tot").textContent = nf(fin[i]);
      const pc = r.tr.querySelector("td.plan-pct");
      pc.textContent = target == null ? "" : `${share.toFixed(1)}% / ${target.toFixed(1)}%`;
      pc.classList.toggle("ok", target != null && d <= tolPct);
      pc.classList.toggle("ng", target != null && d > tolPct);
    });
    const pr = $("tbody").querySelector(`tr.plan[data-pk="${CSS.escape(pk)}"]`);
    if (pr) {
      const newQ = sum(rs.map((r) => r.o));
      pr.querySelector("td.plan-tot").textContent = newQ ? `+${fmt(newQ)} → ${fmt(tot)}` : fmt(tot);
      const pc = pr.querySelector("td.plan-pct");
      pc.textContent = pt ? t("plan.maxDiff", { d: maxd.toFixed(1) }) : "";
      pc.classList.toggle("ok", !!pt && maxd <= tolPct);
      pc.classList.toggle("ng", !!pt && maxd > tolPct);
    }
  }
  function planRefreshAll() { new Set(shown.map(planKey)).forEach(planRefresh); }
  // 合計 N 足をサイズに割り振る: 発注後の在庫の比率が販売の比率に近くなるよう、足りないサイズから埋める (水位合わせ)
  function splitOrder(cur, r, N) {
    const f = (L) => sum(r.map((ri, i) => Math.max(0, ri * L - cur[i])));
    let lo = 0, hi = sum(cur) + N + 1;
    while (f(hi) < N && hi < 1e7) hi *= 2;
    for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (f(mid) < N) lo = mid; else hi = mid; }
    const raw = r.map((ri, i) => Math.max(0, ri * hi - cur[i]));
    const o = raw.map(Math.floor);
    let rest = N - sum(o);
    raw.map((v, i) => [v - Math.floor(v), i]).filter(([, i]) => r[i] > 0).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (rest > 0) { o[i]++; rest--; } });
    return o;
  }
  function allocate(pk, T) {
    const rs = planRows(pk);
    if (!rs.length) return;
    const cur = rs.map((r) => Math.max(0, stockOf(r.it)));
    let r = rs.map((x) => targetOf(x.it));
    const rt = sum(r);
    r = rt ? r.map((v) => v / rt) : r.map(() => 1 / rs.length); // 販売のないモデルは均等
    // 合計数量の許容差 (±足) の範囲で、比率の差が一番小さい割り振りを選ぶ (同じなら入力した数に近い方)
    let best = null;
    for (let N = Math.max(0, T - tolQty); N <= T + tolQty; N++) {
      const o = splitOrder(cur, r, N);
      const fin = cur.map((c, i) => c + o[i]);
      const tot = sum(fin) || 1;
      const dev = Math.max(...fin.map((v, i) => Math.abs(v / tot - r[i]) * 100));
      if (!best || dev < best.dev - 1e-9 || (Math.abs(dev - best.dev) < 1e-9 && Math.abs(N - T) < Math.abs(best.N - T))) best = { N, o, dev };
    }
    rs.forEach((x, i) => { const k = okey(x.it); if (best.o[i]) orders[k] = best.o[i]; else delete orders[k]; });
    applyOrders();
  }
  // 入力の途中で手を止めても (2 秒) 確定して保存する
  let typeTimer = null;
  $("tbody").addEventListener("input", (e) => {
    const inp = e.target;
    if (!inp.classList.contains("ord-in")) return;
    // 1 文字打つたびに Order に入れて、このブラウザにすぐバックアップ (画面を閉じても消えない)
    // サーバーへの保存は、手を止めて 2 秒たったとき (打ち続けている間は待つ)
    const raw = inp.value.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    if (raw === "" || /^\d+$/.test(raw)) {
      commitOrder(inp);
      clearTimeout(autoTimer);
      autoTimer = setTimeout(autoSave, 2000);
      return;
    }
    planRefresh(inp.closest("tr").dataset.pk);
    clearTimeout(typeTimer);
    typeTimer = setTimeout(() => { if (inp.isConnected && inp.value !== inp.defaultValue) commitOrder(inp); }, 2000);
  });
  // 合計数量の欄も打つたびにこのブラウザへ残す
  $("tbody").addEventListener("input", (e) => {
    const inp = e.target;
    if (!inp.classList.contains("plan-in")) return;
    const pk = inp.closest("tr").dataset.pk;
    const T = parseQ(inp.value);
    if (T) planQty[pk] = T; else delete planQty[pk];
    savePlanQty();
  });
  $("tbody").addEventListener("keydown", (e) => {
    const inp = e.target;
    if (!inp.classList.contains("plan-in") || !(e.key === "Enter" || e.key === "Tab")) return;
    e.preventDefault();
    planApply(inp);
  });
  // OK ボタン = Tab / Enter と同じ
  $("tbody").addEventListener("click", (e) => {
    const b = e.target.closest(".plan-ok");
    if (b) planApply(b.parentElement.querySelector(".plan-in"));
  });
  function planApply(inp) {
    const pk = inp.closest("tr").dataset.pk;
    const T = parseQ(inp.value);
    if (T) planQty[pk] = T; else delete planQty[pk];
    savePlanQty();
    if (T) allocate(pk, T);
    // Tab / Enter / OK → このまとまりの最初のサイズの Order へ (数を直せる)
    const first = $("tbody").querySelector(`tr[data-id][data-pk="${CSS.escape(pk)}"] .ord-in`);
    if (first) first.focus();
  }
  $("tbody").addEventListener("focusin", (e) => { if (e.target.classList.contains("plan-in")) e.target.select(); });
  const saveTol = () => {
    tolPct = Math.max(0, parseFloat($("tolPct").value) || 0);
    tolQty = Math.max(0, parseInt($("tolQty").value, 10) || 0);
    try { localStorage.setItem("planTol", JSON.stringify({ pct: tolPct, qty: tolQty })); } catch (_) {}
    if (data) planRefreshAll();
  };
  $("tolPct").value = tolPct;
  $("tolQty").value = tolQty;
  ["tolPct", "tolQty"].forEach((id) => $(id).addEventListener("change", saveTol));
  const ordCellHtml = (it) =>
    `<td class="c ord"><span class="ord-step"><button type="button" class="ord-btn" data-d="-1" tabindex="-1" aria-label="−1">−</button><input class="ord-in" type="text" inputmode="numeric" autocomplete="off" value="${orders[okey(it)] || ""}" aria-label="${esc(`${it.model} ${it.color} ${it.size}`)} Order"><button type="button" class="ord-btn" data-d="1" tabindex="-1" aria-label="+1">+</button></span></td>`;
  // 表を作り直さずに Order の数だけ書き換える (入力中のマスには触れない)
  function applyOrders() {
    const active = document.activeElement;
    $("tbody").querySelectorAll("tr[data-id]").forEach((tr) => {
      const inp = tr.querySelector(".ord-in");
      if (!inp || inp === active) return;
      const v = String(orders[okey(data.items[+tr.dataset.id])] || "");
      inp.value = v;
      inp.defaultValue = v;
    });
    const tc = $("ordTot");
    if (tc) tc.textContent = nf(ordTotal(shown));
    refreshSel();
    updateOrderInfo();
    planRefreshAll();
    if ($("ordDlg").open) renderOrdHistory();
  }
  function updateOrderInfo() {
    const dirty = ordDirty();
    if (dirty && !ordBusy) scheduleAutoSave();
    const n = Object.keys(orders).length;
    const hm = (d) => d.toLocaleTimeString(window.I18N.locale, { hour: "2-digit", minute: "2-digit" });
    $("ordInfo").textContent = n ? t("ord.info", { n: fmt(n), q: fmt(sum(Object.values(orders))) }) : "";
    $("saveOrders").disabled = !dirty || ordBusy;
    $("confirmOrders").disabled = ordBusy || !n;
    $("revertOrders").hidden = !dirty;
    $("ordHistBtn").hidden = !ordHistory.length;
    const st = $("ordState");
    st.classList.toggle("dirty", dirty);
    st.classList.toggle("shared", ordShared && !ordErr && !dirty);
    st.classList.toggle("error", ordShared && ordErr);
    st.classList.toggle("flash", ordFlash);
    st.textContent = ordBusy ? t("ret.saving")
      : dirty ? t("ord.unsaved")
      : !ordShared ? t("sync.local")
      : ordErr ? t("sync.offline")
      : ordFlash ? t("sync.pulled")
      : t("sync.shared", { t: hm(ordLastSaved && (!ordLastSync || ordLastSaved > ordLastSync) ? ordLastSaved : ordLastSync || new Date()) });
    if (typeof renderDrawer === "function" && $("ordDrawer")) renderDrawer();
  }

  // Order のマスの入力 → 合計を更新 (保存ボタンで確定)
  function commitOrder(input) {
    const it = data.items[+input.closest("tr").dataset.id];
    const k = okey(it);
    const raw = input.value.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    if (raw === "" || raw === "0") delete orders[k];
    else if (/^\d+$/.test(raw) && +raw <= 100000) orders[k] = parseInt(raw, 10);
    else {
      input.classList.add("invalid");
      setTimeout(() => input.classList.remove("invalid"), 800);
    }
    input.value = orders[k] || "";
    input.defaultValue = input.value;
    const tc = $("ordTot");
    if (tc) tc.textContent = nf(ordTotal(shown));
    updateOrderInfo();
    planRefresh(planKey(it));
  }
  $("tbody").addEventListener("change", (e) => { if (e.target.classList.contains("ord-in")) { commitOrder(e.target); refreshSel(); } });
  $("tbody").addEventListener("focusin", (e) => { if (e.target.classList.contains("ord-in")) e.target.select(); });
  $("tbody").addEventListener("focusout", (e) => {
    const inp = e.target;
    if (!inp.classList.contains("ord-in") || inp.value !== inp.defaultValue) return;
    const v = String(orders[okey(data.items[+inp.closest("tr").dataset.id])] || "");
    inp.value = v;
    inp.defaultValue = v;
  });
  // Enter / ↑↓ で上下のマスへ
  $("tbody").addEventListener("keydown", (e) => {
    const input = e.target;
    if (!input.classList.contains("ord-in")) return;
    let dir = 0;
    if (e.key === "Enter" || e.key === "ArrowDown") dir = e.shiftKey && e.key === "Enter" ? -1 : 1;
    else if (e.key === "ArrowUp") dir = -1;
    else if (e.key === "Tab") dir = e.shiftKey ? -1 : 1; // Tab = 発注予定数量として確定して次のサイズへ
    else if (e.key === "Escape") { input.value = input.defaultValue; input.blur(); return; }
    if (!dir) return;
    e.preventDefault();
    if (input.value !== input.defaultValue) commitOrder(input);
    let tr = input.closest("tr");
    do { tr = dir > 0 ? tr.nextElementSibling : tr.previousElementSibling; } while (tr && !tr.dataset.id);
    const next = tr && tr.querySelector(".ord-in");
    if (next) next.focus(); else input.blur();
  });
  const blurOrder = () => {
    const a = document.activeElement;
    if (a && a.classList.contains("ord-in")) a.blur(); // 入力中の値を確定させる
  };

  $("saveOrders").addEventListener("click", async () => {
    if (ordBusy) return;
    blurOrder();
    if (!ordDirty()) return updateOrderInfo();
    ordBusy = true;
    updateOrderInfo();
    try { await saveOrders(); } finally { ordBusy = false; applyOrders(); }
  });
  $("revertOrders").addEventListener("click", () => {
    if (!confirm(t("ord.confirmRevert"))) return;
    orders = { ...ordSaved };
    applyOrders();
  });
  // Confirm Order: Order 名を入れる確認のポップ → 確定
  $("confirmOrders").addEventListener("click", () => {
    if (ordBusy) return;
    blurOrder();
    const n = Object.keys(orders).length;
    if (!n) return;
    $("confirmSub").textContent = t("ord.confirm", { n: fmt(n), q: fmt(sum(Object.values(orders))) });
    const d = new Date();
    $("ordName").value = `Order ${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    $("confirmDlg").returnValue = "";
    $("confirmDlg").showModal();
    $("ordName").select();
  });
  $("ordName").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("confirmDlg").close("yes"); } });
  $("confirmDlg").addEventListener("close", () => { if ($("confirmDlg").returnValue === "yes") doConfirm($("ordName").value.trim()); });
  async function doConfirm(name) {
    if (ordBusy) return;
    ordBusy = true;
    updateOrderInfo();
    try {
      if (ordDirty() && !(await saveOrders())) return;
      if (ordShared) {
        const j = await ordPost({ confirm: true, name });
        ordMerge(j);
        orders = ordClean(j.draft);
      } else {
        const items = { ...ordSaved };
        ordHistory = [{ at: new Date().toISOString(), items, total: sum(Object.values(items)), ...(name ? { name } : {}) }, ...ordHistory].slice(0, 50);
        ordSaved = {};
        orders = {};
        ordUpdatedAt = new Date().toISOString();
        ordSaveLocal();
      }
      ordLastSaved = new Date();
      ordOpenAt = 0;
      ordBusy = false;
      applyOrders();
      openOrdHistory();
      if (ordHistory[0]) exportPoForm(ordHistory[0]); // 確定した数量を入れたメーカー向けの Order Sheet をダウンロード
    } catch (e) {
      console.error(e);
      ordErr = true;
      alert(t("ord.confirmFail"));
    } finally { ordBusy = false; applyOrders(); }
  }

  /* 確定履歴 */
  const odlg = $("ordDlg");
  let ordOpenAt = 0; // 開いている履歴 (番号)
  const fmtAt = (s) => new Date(s).toLocaleString(window.I18N.locale, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  function ordRows(items) {
    const byKey = new Map(data.items.map((it) => [okey(it), it]));
    return Object.entries(items).map(([k, q]) => {
      const it = byKey.get(k);
      return { k, q, it, code: it ? it.code : k.includes("|") ? "" : k, model: it ? it.model : k, color: it ? it.color : "", size: it ? it.size : "" };
    }).sort((a, b) => (a.it ? a.it._id : 1e9) - (b.it ? b.it._id : 1e9));
  }
  // 発注書の式を計算する (SUM(範囲)・掛け算・足し算・引き算・NA() のみ。それ以外の式は結果を空にして Excel の再計算に任せる)
  function recalcSheet(ws) {
    const colNum = (L) => [...L].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    const memo = new Map(), busy = new Set();
    const val = (addr) => {
      const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(addr);
      if (!m) return NaN;
      const cell = ws.getRow(+m[2]).getCell(colNum(m[1]));
      const f = cell.formula;
      if (f) return evalF(cell.address, f);
      const v = cell.value;
      return typeof v === "number" ? v : 0;
    };
    const evalF = (key, f) => {
      if (memo.has(key)) return memo.get(key);
      if (busy.has(key)) return NaN;
      busy.add(key);
      let r = NaN;
      try {
        const ex = String(f).replace(/^=/, "").replace(/\s+/g, "").toUpperCase()
          .replace(/SUM\(\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)\)/g, (_, c1, r1, c2, r2) => {
            let t = 0;
            for (let rr = +r1; rr <= +r2; rr++) for (let cc = colNum(c1); cc <= colNum(c2); cc++) {
              const cell = ws.getRow(rr).getCell(cc);
              t += cell.formula ? evalF(cell.address, cell.formula) || 0 : typeof cell.value === "number" ? cell.value : 0;
            }
            return `(${t})`;
          })
          .replace(/\$?[A-Z]+\$?\d+/g, (a) => `(${val(a)})`);
        if (ex === "NA()") r = null;
        else if (/^[\d.()+\-*/eE]+$/.test(ex)) r = Function(`"use strict";return (${ex});`)();
      } catch (_) { r = NaN; }
      busy.delete(key);
      memo.set(key, r);
      return r;
    };
    ws.eachRow({ includeEmpty: false }, (row) => row.eachCell({ includeEmpty: false }, (cell) => {
      const f = cell.formula;
      if (!f) return;
      const r = evalF(cell.address, f);
      cell.value = Number.isFinite(r) ? { formula: f, result: Math.round(r * 1e6) / 1e6 } : r === null ? { formula: f, result: { error: "#N/A" } } : { formula: f };
    }));
  }
  // メーカーに送る発注書 (public/po_form.xlsx = SS27 DISTRIBUTOR PO FORM) に、確定した数量を入れてダウンロードする
  // 行 = モデル (D 列)・カラー (F 列)・性別 (H 列)、列 = サイズ (2 行目の 35〜53)。ひな型に入っている数量は消してから入れる
  async function exportPoForm(h) {
    if (!h) return;
    try {
      const ExcelJS = await loadExcelJs();
      const buf = await (await fetch(`po_form.xlsx?t=${Date.now()}`, { cache: "no-store" })).arrayBuffer();
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf);
      const ws = wb.worksheets[0];
      const nk = (x) => String(x == null ? "" : x).toLowerCase().replace(/[^a-z0-9]/g, "");
      const sizeCol = {};
      ws.getRow(2).eachCell((c, col) => { if (typeof c.value === "number") sizeCol[c.value] = col; });
      const cols = Object.values(sizeCol);
      const rowOf = new Map();
      ws.eachRow((row, r) => {
        if (r < 3) return;
        const model = row.getCell(4).value, color = row.getCell(6).value, g = row.getCell(8).value;
        if (!model || !g || typeof model !== "string") return;
        cols.forEach((c) => { const cell = row.getCell(c); if (typeof cell.value === "number") cell.value = null; }); // 前の発注数を消す
        const k = `${nk(model)}|${nk(typeof color === "string" ? color : "")}|${String(g).trim().toUpperCase()}`;
        if (!rowOf.has(k)) rowOf.set(k, r);
      });
      const miss = [];
      for (const rr of ordRows(h.items || {})) {
        const m = /^([MWU])\s*(\d+(?:\.\d+)?)$/.exec(String(rr.size).trim());
        const r = m && rowOf.get(`${nk(shortModel(rr.model))}|${nk(rr.color)}|${m[1]}`);
        const c = m && sizeCol[+m[2]];
        if (!r || !c) { miss.push(rr); continue; }
        const cell = ws.getRow(r).getCell(c);
        cell.value = (typeof cell.value === "number" ? cell.value : 0) + rr.q;
      }
      // 発注書にない商品 (モデル・カラーが発注書の行にない) は別のシートに出す
      if (miss.length) {
        const ms = wb.addWorksheet("Not in form");
        ms.columns = [{ header: "Code", width: 22 }, { header: "Model", width: 24 }, { header: "Color", width: 22 }, { header: "Size", width: 8 }, { header: "Order", width: 8 }];
        ms.getRow(1).font = { bold: true };
        miss.forEach((r) => ms.addRow([r.code, shortModel(r.model), r.color, r.size, r.q]));
      }
      // 式のマス (Total quantity・Total amount・合計など) の計算結果を、入れた数量で計算し直して書き込む
      // (ひな型には前の発注で計算した結果が残っていて、再計算しないアプリではその古い数が見えてしまうため)
      recalcSheet(ws);
      wb.calcProperties = { ...(wb.calcProperties || {}), fullCalcOnLoad: true }; // Excel では開いたときにも再計算
      const out = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const d = new Date(h.at);
      const pad = (n) => String(n).padStart(2, "0");
      const nm = String(h.name || "").replace(/[\\/:*?"<>|]+/g, "_").trim();
      a.download = `PO_FORM_${nm ? `${nm}_` : ""}${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      if (miss.length) alert(t("ord.poMiss", { n: fmt(miss.length), q: fmt(sum(miss.map((r) => r.q))) }));
    } catch (err) {
      console.error(err);
      alert(t("xlsx.fail"));
    }
  }
  function renderOrdHistory() {
    if (!ordHistory.length) { $("ordBody").innerHTML = `<p class="recv-empty">${esc(t("ord.noHistory"))}</p>`; return; }
    $("ordBody").innerHTML = ordHistory.map((h, n) => {
      const rows = ordRows(h.items || {});
      return `<details class="ord-h-item"${n === ordOpenAt ? " open" : ""} data-n="${n}">
        <summary><b>${esc(fmtAt(h.at))}</b><span class="ord-name">${esc(h.name || t("ord.noName"))}</span><span>${esc(t("ord.histSum", { n: fmt(rows.length), q: fmt(h.total || 0) }))}</span>
          <button type="button" class="ghost small" data-csv="${n}">CSV</button><button type="button" class="ghost small" data-poform="${n}">Order Sheet</button></summary>
        <table class="ord-list"><thead><tr><th>Model</th><th>Color</th><th>Size</th><th>Order</th></tr></thead><tbody>
          ${rows.map((r) => `<tr><td title="${esc(r.code)}">${esc(shortModel(r.model))}</td><td>${esc(r.color)}</td><td class="c">${esc(r.size)}</td><td class="c b">${fmt(r.q)}</td></tr>`).join("")}
        </tbody></table></details>`;
    }).join("");
  }
  // モデル名を押す → そのモデルの全カラー・全サイズ (表に出していないサイズも) の販売実績
  //   2023〜2026・Import・Sales Total = オフィスの在庫管理表 (office_sheet.json)。表にないモデルの 2026 は月平均販売 × 月数
  const mhDlg = $("mhDlg");
  function openModelHist(model) {
    const mk = osKey(shortModel(model));
    const key = (c, s) => `${osKey(c)}|${s}`;
    const rows = new Map();
    (OS ? OS.rows : []).filter((r) => osKey(shortModel(r.model)) === mk).forEach((r) => rows.set(key(r.color, r.size), { color: r.color, size: r.size, os: r, q: 0, shown: false }));
    const shownIds = new Set(data.items.map((it) => `${it.model}|${it.code}|${it.color}|${it.size}`));
    const months = (s) => (data.salesRate && data.salesRate.months[s] ? data.salesRate.months[s][2] : 0);
    (data.allItems || data.items).filter((it) => osKey(shortModel(it.model)) === mk).forEach((it) => {
      const k = key(it.color, it.size);
      const r = rows.get(k) || { color: it.color, size: it.size, os: null, q: 0, shown: false, est: 0 };
      r.q += sum(it.qty);
      r.shown = r.shown || shownIds.has(`${it.model}|${it.code}|${it.color}|${it.size}`);
      if (!r.os && Array.isArray(it.rate)) r.est = (r.est || 0) + sum(it.rate.map((v, g) => (v || 0) * months(data.stores[g])));
      rows.set(k, r);
    });
    const list = [...rows.values()].sort((a, b) => String(a.size)[0].localeCompare(String(b.size)[0]) || a.color.localeCompare(b.color) || sizeKey(a.size)[1] - sizeKey(b.size)[1]);
    const v = (r, k) => (r.os ? r.os[k] : k === "s2026" && r.est ? Math.round(r.est) : null);
    const cell = (x) => `<td class="c">${x == null ? "–" : nf(x)}</td>`;
    const tot = (k) => sum(list.map((r) => v(r, k) || 0));
    $("mhTitle").textContent = shortModel(model);
    $("mhBody").innerHTML = !list.length ? `<p class="recv-empty">${esc(t("mh.none"))}</p>` : `<table class="ord-list mh-list"><thead><tr><th>Color</th><th>Size</th><th>Import</th><th>2023</th><th>2024</th><th>2025</th><th>2026</th><th>Sales Total</th><th>${esc(t("mh.stock"))}</th></tr></thead><tbody>
      ${list.map((r) => `<tr${r.shown ? "" : ' class="mh-hidden"'}><td>${esc(r.color)}</td><td class="c">${esc(r.size)}</td>${["imp", "s2023", "s2024", "s2025", "s2026", "st"].map((k) => cell(v(r, k))).join("")}<td class="c b">${nf(r.q)}</td></tr>`).join("")}
      <tr class="mh-tot"><td>Total</td><td></td>${["imp", "s2023", "s2024", "s2025", "s2026", "st"].map((k) => cell(tot(k))).join("")}<td class="c b">${nf(sum(list.map((r) => r.q)))}</td></tr></tbody></table>`;
    $("mhNote").textContent = t(list.some((r) => r.os) ? "mh.note" : "mh.noteNoOs");
    if (!mhDlg.open) mhDlg.showModal();
  }
  $("tbody").addEventListener("click", (e) => {
    const td = e.target.closest("td.mdl");
    if (td && !window.getSelection().toString()) openModelHist(td.dataset.model);
  });

  function openOrdHistory() {
    renderOrdHistory();
    if (!odlg.open) odlg.showModal();
  }
  $("ordHistBtn").addEventListener("click", () => { ordOpenAt = 0; openOrdHistory(); });
  odlg.addEventListener("click", (e) => {
    const pf = e.target.closest("[data-poform]");
    if (pf) { e.preventDefault(); exportPoForm(ordHistory[+pf.dataset.poform]); return; }
    const b = e.target.closest("[data-csv]");
    if (!b) return;
    e.preventDefault();
    const h = ordHistory[+b.dataset.csv];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["Code", "Model", "Color", "Size", "Order"], ...ordRows(h.items || {}).map((r) => [r.code, r.model, r.color, r.size, r.q]), ["Total", "", "", "", h.total || 0]];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + lines.map((r) => r.map(q).join(",")).join("\r\n")], { type: "text/csv" }));
    const d = new Date(h.at);
    a.download = `order_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  odlg.addEventListener("toggle", (e) => { if (e.target.matches && e.target.matches("details[open]")) ordOpenAt = +e.target.dataset.n; }, true);

  /* ---------- 行のチェック (Model の左)。見出しのチェックで全選択。コピー・CSV・選択解除 ---------- */
  const rowSel = new Set(); // チェックした行 (item._id)
  function updateRowBar() {
    const bar = $("rowBar");
    const ids = shown.map((it) => it._id);
    const n = ids.filter((id) => rowSel.has(id)).length;
    bar.hidden = !n;
    $("rowBarN").textContent = t("rows.selected", { n: fmt(n) });
    if (window.EXPORT_BAR_UPDATE) window.EXPORT_BAR_UPDATE();
    const all = $("chkAll");
    if (all) { all.checked = n > 0 && n === ids.length; all.indeterminate = n > 0 && n < ids.length; }
  }
  const selectedItems = () => shown.filter((it) => rowSel.has(it._id));
  $("tbody").addEventListener("change", (e) => {
    if (!e.target.classList.contains("row-chk")) return;
    const tr = e.target.closest("tr");
    const id = +tr.dataset.id;
    if (e.target.checked) rowSel.add(id); else rowSel.delete(id);
    tr.classList.toggle("rsel", e.target.checked);
    updateRowBar();
  });
  // Shift+クリックで前にチェックした行からまとめてチェック
  let lastChk = null;
  $("tbody").addEventListener("click", (e) => {
    const cb = e.target.closest(".row-chk");
    if (!cb) return;
    const trs = [...$("tbody").querySelectorAll("tr[data-id]")];
    const idx = trs.indexOf(cb.closest("tr"));
    if (e.shiftKey && lastChk != null && lastChk !== idx) {
      const [a, b] = [Math.min(lastChk, idx), Math.max(lastChk, idx)];
      for (let k = a; k <= b; k++) {
        const c = trs[k].querySelector(".row-chk");
        c.checked = cb.checked;
        trs[k].classList.toggle("rsel", cb.checked);
        if (cb.checked) rowSel.add(+trs[k].dataset.id); else rowSel.delete(+trs[k].dataset.id);
      }
      updateRowBar();
    }
    lastChk = idx;
  });
  document.addEventListener("change", (e) => {
    if (e.target.id !== "chkAll") return;
    shown.forEach((it) => (e.target.checked ? rowSel.add(it._id) : rowSel.delete(it._id)));
    $("tbody").querySelectorAll("tr[data-id]").forEach((tr) => {
      tr.classList.toggle("rsel", e.target.checked);
      const c = tr.querySelector(".row-chk");
      if (c) c.checked = e.target.checked;
    });
    updateRowBar();
  });
  $("rowCopy").addEventListener("click", () => {
    const m = tableMatrix(selectedItems());
    const tsv = m.map((r) => r.map((v) => String(v ?? "").replace(/[\t\n]/g, " ")).join("\t")).join("\n");
    (navigator.clipboard ? navigator.clipboard.writeText(tsv) : Promise.reject()).then(() => {
      const b = $("rowCopy"); b.textContent = t("rows.copied"); setTimeout(() => (b.textContent = t("rows.copy")), 1200);
    }).catch(() => alert(t("rows.copyFail")));
  });
  $("rowCsv").addEventListener("click", () => downloadCsv(tableMatrix(selectedItems()), `stock_selected_${selectedItems().length}.csv`));
  $("rowClear").addEventListener("click", () => {
    rowSel.clear();
    $("tbody").querySelectorAll("tr.rsel").forEach((tr) => { tr.classList.remove("rsel"); const c = tr.querySelector(".row-chk"); if (c) c.checked = false; });
    updateRowBar();
  });

  /* ---------- 見出しを押すと、その列 (まとめ見出しならその下の列すべて) を色付けする。もう一度押すと解除 ---------- */
  const hlCols = new Set();
  let frameCols = 0;
  // 見出しの各マスが表の何列目かを、rowspan・colspan を考えて求める
  function headCols(th) {
    const rows = [...$("thead").querySelectorAll("tr.h1, tr.h2")];
    const grid = [];
    let found = null;
    rows.forEach((tr, r) => {
      grid[r] = grid[r] || [];
      let c = 0;
      [...tr.children].forEach((cell) => {
        while (grid[r][c]) c++;
        const cs = cell.colSpan || 1, rs = cell.rowSpan || 1;
        for (let dr = 0; dr < rs; dr++) for (let dc = 0; dc < cs; dc++) { grid[r + dr] = grid[r + dr] || []; grid[r + dr][c + dc] = true; }
        if (cell === th) found = Array.from({ length: cs }, (_, k) => c + k);
        c += cs;
      });
    });
    return found || [];
  }
  function paintCols() {
    if (window.EXPORT_BAR_UPDATE) setTimeout(window.EXPORT_BAR_UPDATE, 0);
    $("tbody").querySelectorAll("td.colhl").forEach((td) => td.classList.remove("colhl"));
    $("thead").querySelectorAll("th.colhl").forEach((th) => th.classList.remove("colhl"));
    if (!hlCols.size) return;
    $("tbody").querySelectorAll("tr").forEach((tr) => hlCols.forEach((c) => { const td = tr.cells[c]; if (td && !td.classList.contains("empty")) td.classList.add("colhl"); }));
    $("thead").querySelectorAll("tr.h1 th, tr.h2 th").forEach((th) => { if (headCols(th).some((c) => hlCols.has(c))) th.classList.add("colhl"); });
  }
  $("thead").addEventListener("click", (e) => {
    if (e.target.closest(".af, input, button")) return;
    const th = e.target.closest("tr.h1 th, tr.h2 th");
    if (!th) return;
    const cols = headCols(th);
    if (!cols.length || cols[0] <= VIEW_TEXT.length) return; // チェック・Model・Color・Size は対象外
    const on = !cols.every((c) => hlCols.has(c));
    cols.forEach((c) => (on ? hlCols.add(c) : hlCols.delete(c)));
    paintCols();
  });

  /* ---------- Order の −/+ ボタン ---------- */
  $("tbody").addEventListener("click", (e) => {
    const b = e.target.closest(".ord-btn");
    if (!b) return;
    const input = b.parentElement.querySelector(".ord-in");
    const cur = parseInt(String(input.value).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)), 10) || 0;
    input.value = Math.max(0, cur + Number(b.dataset.d)) || "";
    commitOrder(input);
  });

  /* ---------- Order の下書きパネル (右側)。入力した Order の一覧・合計・保存・確定 ---------- */
  const drawer = $("ordDrawer");
  function renderDrawer() {
    const byKey = new Map(data ? data.items.map((it) => [okey(it), it]) : []);
    const lines = Object.entries(orders).map(([k, q]) => ({ k, q, it: byKey.get(k) }))
      .sort((a, b) => (a.it ? a.it._id : 1e9) - (b.it ? b.it._id : 1e9));
    $("ordFab").hidden = false;
    $("ordFabN").textContent = lines.length ? `${fmt(sum(lines.map((l) => l.q)))}` : "";
    $("ordFab").classList.toggle("has", !!lines.length);
    $("ordFab").classList.toggle("dirty", ordDirty());
    if (drawer.hidden) return;
    $("drawerList").innerHTML = lines.length ? lines.map((l) => `<tr data-k="${esc(l.k)}">
        <td>${esc(l.it ? shortModel(l.it.model) : l.k)}</td><td>${esc(l.it ? l.it.color : "")}</td><td class="c">${esc(l.it ? l.it.size : "")}</td>
        <td class="c b">${fmt(l.q)}</td><td><button type="button" class="drawer-x" data-k="${esc(l.k)}" aria-label="×">×</button></td></tr>`).join("")
      : `<tr><td colspan="5" class="drawer-empty">${esc(t("drawer.empty"))}</td></tr>`;
    $("drawerTotal").textContent = t("drawer.total", { q: fmt(sum(lines.map((l) => l.q))), n: fmt(lines.length) });
    $("drawerState").textContent = $("ordState").textContent;
    $("drawerState").className = $("ordState").className;
    $("drawerSave").disabled = $("saveOrders").disabled;
    $("drawerConfirm").disabled = $("confirmOrders").disabled;
  }
  $("ordFab").addEventListener("click", () => { drawer.hidden = !drawer.hidden; document.body.classList.toggle("drawer-open", !drawer.hidden); renderDrawer(); fitTable(); });
  $("drawerClose").addEventListener("click", () => { drawer.hidden = true; document.body.classList.remove("drawer-open"); fitTable(); });
  $("drawerSave").addEventListener("click", () => $("saveOrders").click());
  $("drawerConfirm").addEventListener("click", () => $("confirmOrders").click());
  $("drawerHist").addEventListener("click", () => $("ordHistBtn").click());
  // Clear Order: 確認 (Yes / No) のあと、入力中の Order をすべて消す (自動保存で共有の下書きからも消える)
  $("drawerClear").addEventListener("click", () => {
    const n = Object.keys(orders).length;
    if (!n) { alert(t("drawer.empty")); return; }
    $("clearSub").textContent = t("drawer.clearSub", { n: fmt(n), q: fmt(sum(Object.values(orders))) });
    $("clearDlg").returnValue = "";
    $("clearDlg").showModal();
  });
  $("clearDlg").addEventListener("close", () => {
    if ($("clearDlg").returnValue !== "yes") return;
    blurOrder();
    orders = {};
    Object.keys(planQty).forEach((k) => delete planQty[k]);
    savePlanQty();
    $("tbody").querySelectorAll(".plan-in").forEach((x) => (x.value = ""));
    applyOrders();
  });
  // Order 下書きを Excel に出力 (Model・Color・Size・品番・Order 数、参考に Company Total Stock)
  $("drawerXlsx").addEventListener("click", async () => {
    const btn = $("drawerXlsx");
    const byKey = new Map(data ? data.items.map((it) => [okey(it), it]) : []);
    const lines = Object.entries(orders).map(([k, q]) => ({ k, q, it: byKey.get(k) }))
      .sort((a, b) => (a.it ? a.it._id : 1e9) - (b.it ? b.it._id : 1e9));
    if (!lines.length) { alert(t("drawer.empty")); return; }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = t("xlsx.creating");
    try {
      const ExcelJS = await loadExcelJs();
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Order");
      ws.columns = [{ width: 5 }, { width: 22 }, { width: 26 }, { width: 22 }, { width: 8 }, { width: 10 }, { width: 14 }];
      ws.addRow([`Draft Order  ${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`]).font = { bold: true, size: 13 };
      ws.addRow([]);
      const head = ws.addRow(["No", "Code", "Model", "Color", "Size", "Order Qty", "Company Total Stock"]);
      head.eachCell((c) => {
        c.font = { bold: true, color: { argb: "FFFFFFFF" } };
        c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF166534" } };
        c.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
      });
      lines.forEach((l, n) => {
        const it = l.it;
        ws.addRow([n + 1, it ? it.code || "" : "", it ? shortModel(it.model) : l.k, it ? it.color : "", it ? it.size : "", l.q, it ? it._tq : null]);
      });
      const tot = ws.addRow(["", "", "Total", "", "", sum(lines.map((l) => l.q)), null]);
      tot.font = { bold: true };
      const first = 4, last = ws.rowCount;
      for (let r = first - 1; r <= last; r++) ws.getRow(r).eachCell({ includeEmpty: true }, (c, col) => {
        if (col > 7) return;
        c.border = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } };
        if (r >= first && [1, 5, 6, 7].includes(col)) c.alignment = { horizontal: "center" };
      });
      ws.getRow(last).eachCell({ includeEmpty: true }, (c, col) => { if (col <= 7) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCF3D0" } }; });
      ws.views = [{ state: "frozen", ySplit: 3 }];
      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = `Order_draft_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      console.error(err);
      alert(t("xlsx.fail"));
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
  drawer.addEventListener("click", (e) => {
    const x = e.target.closest(".drawer-x");
    if (x) { delete orders[x.dataset.k]; applyOrders(); return; }
    const tr = e.target.closest("tr[data-k]");
    if (!tr) return;
    // 行を押すと在庫一覧のその行へ移動して Order 欄にカーソル
    const it = data.items.find((i) => okey(i) === tr.dataset.k);
    const row = it && $("tbody").querySelector(`tr[data-id="${it._id}"]`);
    if (row) { row.scrollIntoView({ block: "center", behavior: "smooth" }); const inp = row.querySelector(".ord-in"); if (inp) setTimeout(() => inp.focus(), 300); }
  });

  /* ---------- 表示の切り替え: Details (Pathwild から右)・在庫ヒートマップ ---------- */
  let heat = false;
  try { heat = localStorage.getItem("heat") === "1"; } catch (_) {}
  const applyToggles = () => {
    $("detailsToggle").setAttribute("aria-pressed", showDetails);
    $("detailsToggle").querySelector("span").textContent = t(showDetails ? "details.hide" : "details.show");
    $("heatToggle").checked = heat;
    document.body.classList.toggle("heat", heat);
  };
  $("detailsToggle").addEventListener("click", () => {
    showDetails = !showDetails;
    try { localStorage.setItem("showDetails", showDetails ? "1" : "0"); } catch (_) {}
    applyToggles();
    if (data) { renderFrame(data); render(); }
  });
  $("heatToggle").addEventListener("change", (e) => {
    heat = e.target.checked;
    try { localStorage.setItem("heat", heat ? "1" : "0"); } catch (_) {}
    applyToggles();
  });
  applyToggles();

  /* ---------- 返品の受領 (オフィスに届いたら「受領完了」で Office 在庫へ) ---------- */
  const dlg = $("recvDlg");
  const itemByKey = () => {
    const m = new Map();
    data.items.forEach((it) => data.stores.forEach((_, i) => hasRet(i) && m.set(rkey(it, i), { it, i })));
    return m;
  };
  function recvGroups(map) {
    const by = itemByKey();
    const out = new Map(); // 店舗 → [{ k, it, q }]
    Object.entries(map).forEach(([k, q]) => {
      const hit = by.get(k);
      const store = k.slice(k.lastIndexOf("@") + 1);
      if (!out.has(store)) out.set(store, []);
      out.get(store).push({ k, it: hit ? hit.it : null, q });
    });
    const order = (s) => { const i = data.stores.indexOf(s); return i < 0 ? 99 : i; };
    return [...out.entries()].sort((a, b) => order(a[0]) - order(b[0]))
      .map(([store, rows]) => [store, rows.sort((a, b) => (a.it ? a.it._id : 1e9) - (b.it ? b.it._id : 1e9))]);
  }
  const itemLabel = (r) => (r.it ? `${shortModel(r.it.model)} / ${r.it.color} / ${r.it.size}` : r.k.slice(0, r.k.lastIndexOf("@")));
  // 手順 1: 店舗の一覧 → 手順 2: 選んだ店舗のモデルごとの明細 (チェックして「受領完了」)
  let recvStore = null;
  function renderRecv() {
    const pend = new Map(recvGroups(saved)), done = new Map(recvGroups(received));
    if (recvStore && !pend.has(recvStore) && !done.has(recvStore)) recvStore = null;
    const keep = new Set([...dlg.querySelectorAll(".recv-one:checked")].map((b) => b.dataset.k)); // 再描画してもチェックを残す
    const dirty = isDirty();
    $("recvWarn").hidden = !dirty;
    $("recvWarn").textContent = dirty ? t("recv.unsaved") : "";
    const cnt = (rows) => t("recv.count", { n: fmt(rows.length), q: fmt(sum(rows.map((r) => r.q))) });
    $("recvFoot").hidden = !recvStore;
    if (!recvStore) {
      const stores = [...new Set([...pend.keys(), ...done.keys()])].sort((a, b) => data.stores.indexOf(a) - data.stores.indexOf(b));
      $("recvBody").innerHTML = `<p class="recv-step">${esc(t("recv.step1"))}</p>` + (stores.length
        ? `<div class="recv-stores">${stores.map((st) => {
            const p = pend.get(st) || [], d = done.get(st) || [];
            return `<button type="button" class="recv-storebtn" data-store="${esc(st)}">
              <b>${esc(st)}</b>
              <span class="recv-pend">${p.length ? `${esc(t("recv.transitShort"))} ${esc(cnt(p))}` : esc(t("recv.allDone"))}</span>
              <span class="recv-doneinfo">${d.length ? `${esc(t("recv.doneShort"))} ${esc(cnt(d))}` : ""}</span>
              <span class="recv-go" aria-hidden="true">›</span>
            </button>`;
          }).join("")}</div>`
        : `<p class="recv-empty">${esc(t("recv.none"))}</p>`);
      return;
    }
    const p = pend.get(recvStore) || [], d = done.get(recvStore) || [];
    // モデルごとにまとめる (在庫表の並び順)
    const models = new Map();
    p.forEach((r) => {
      const m = r.it ? shortModel(r.it.model) : r.k.slice(0, r.k.lastIndexOf("@"));
      if (!models.has(m)) models.set(m, []);
      models.get(m).push(r);
    });
    $("recvBody").innerHTML = `
      <div class="recv-nav">
        <button type="button" class="link-btn" data-back>‹ ${esc(t("recv.back"))}</button>
        <b>${esc(recvStore)}</b>
        <span class="recv-count">${p.length ? `${esc(t("recv.transitShort"))} ${esc(cnt(p))}` : esc(t("recv.allDone"))}</span>
      </div>` +
      (p.length ? `
      <p class="recv-step">${esc(t("recv.step2"))}</p>
      <label class="recv-selall"><input type="checkbox" class="recv-all"> ${esc(t("af.selectAll"))}</label>
      ${[...models.entries()].map(([m, rows], mi) => `
        <div class="recv-model">
          <div class="recv-mhead">
            <label><input type="checkbox" class="recv-m" data-m="${mi}"> <b>${esc(m)}</b></label>
            <span class="recv-count">${esc(cnt(rows))}</span>
          </div>
          <table class="recv-tbl">
            <thead><tr><th></th><th>${esc(t("recv.colColor"))}</th><th>${esc(t("recv.colSize"))}</th><th>${esc(t("recv.colQty"))}</th></tr></thead>
            <tbody>${rows.map((r) => `
              <tr>
                <td><input type="checkbox" class="recv-one" id="rc-${esc(r.k)}" data-k="${esc(r.k)}" data-m="${mi}" ${keep.has(r.k) ? "checked" : ""}></td>
                <td><label for="rc-${esc(r.k)}">${esc(r.it ? r.it.color : "")}</label></td>
                <td class="c"><label for="rc-${esc(r.k)}">${esc(r.it ? r.it.size : "")}</label></td>
                <td class="n">${fmt(r.q)}</td>
              </tr>`).join("")}</tbody>
          </table>
        </div>`).join("")}` : `<p class="recv-empty">${esc(t("recv.storeNone"))}</p>`) +
      (d.length ? `
      <details class="recv-done">
        <summary>${esc(t("recv.done"))}: ${esc(cnt(d))}</summary>
        <ul>${d.map((r) => `<li><span>${esc(itemLabel(r))}</span><em>${fmt(r.q)}</em><button type="button" class="link-btn" data-undo="${esc(r.k)}">${esc(t("recv.undo"))}</button></li>`).join("")}</ul>
      </details>` : "");
    updateRecvSel();
  }
  function updateRecvSel() {
    const on = [...dlg.querySelectorAll(".recv-one:checked")];
    const q = sum(on.map((b) => saved[b.dataset.k] || 0));
    $("recvSel").textContent = on.length ? t("recv.sel", { n: fmt(on.length), q: fmt(q) }) : t("recv.selNone");
    $("recvDo").disabled = !on.length || recvBusy;
    $("recvDo").textContent = t("recv.do", { q: fmt(q) });
    const setBox = (box, boxes) => {
      const n = boxes.filter((b) => b.checked).length;
      box.checked = n > 0 && n === boxes.length;
      box.indeterminate = n > 0 && n < boxes.length;
    };
    dlg.querySelectorAll(".recv-m").forEach((m) => setBox(m, [...dlg.querySelectorAll(`.recv-one[data-m="${m.dataset.m}"]`)]));
    const all = dlg.querySelector(".recv-all");
    if (all) setBox(all, [...dlg.querySelectorAll(".recv-one")]);
  }
  async function moveReturns(receive, unreceive) {
    recvBusy = true;
    updateRecvSel();
    try {
      if (shared) await postReturns({ receive, unreceive });
      else {
        receive.forEach((k) => { if (saved[k]) { received[k] = (received[k] || 0) + saved[k]; delete saved[k]; delete returns[k]; } });
        unreceive.forEach((k) => { if (received[k]) { saved[k] = (saved[k] || 0) + received[k]; returns[k] = saved[k]; delete received[k]; } });
        saveLocal();
      }
      lastSaved = new Date();
      applyRemote();
    } catch (e) {
      console.error(e);
      alert(t("ret.saveFailShared"));
    } finally {
      recvBusy = false;
      renderRecv();
    }
  }
  $("receiveReturns").addEventListener("click", () => {
    recvStore = null;
    renderRecv();
    dlg.showModal();
  });
  dlg.addEventListener("change", (e) => {
    if (e.target.classList.contains("recv-all")) dlg.querySelectorAll(".recv-one").forEach((b) => (b.checked = e.target.checked));
    if (e.target.classList.contains("recv-m")) {
      dlg.querySelectorAll(`.recv-one[data-m="${e.target.dataset.m}"]`).forEach((b) => (b.checked = e.target.checked));
    }
    updateRecvSel();
  });
  dlg.addEventListener("click", (e) => {
    const storeBtn = e.target.closest(".recv-storebtn");
    if (storeBtn) { recvStore = storeBtn.dataset.store; renderRecv(); $("recvBody").scrollTop = 0; return; }
    if (e.target.closest("[data-back]")) { recvStore = null; renderRecv(); return; }
    const undo = e.target.closest("[data-undo]");
    if (undo && !recvBusy && confirm(t("recv.confirmUndo"))) moveReturns([], [undo.dataset.undo]);
  });
  $("recvDo").addEventListener("click", () => {
    const keys = [...dlg.querySelectorAll(".recv-one:checked")].map((b) => b.dataset.k);
    const q = sum(keys.map((k) => saved[k] || 0));
    if (keys.length && confirm(t("recv.confirm", { n: fmt(keys.length), q: fmt(q) }))) moveReturns(keys, []);
  });

  // Ctrl+S / ⌘+S でも保存
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      $(RETURNS_ON && isDirty() ? "saveReturns" : "saveOrders").click();
    }
  });
  // 未保存のままページを閉じようとしたら確認
  window.addEventListener("beforeunload", (e) => {
    if (data && isDirty()) { e.preventDefault(); e.returnValue = ""; } // Order はバックアップ済み + 閉じるときに保存するので確認しない
  });

  function render() {
    updateFilterUi();
    const rows = filtered();
    renderKpis(rows);
    renderCharts(rows);
    renderTable(rows);
    const filteredNow = rows.length !== data.items.length;
    $("detailNote").textContent = filteredNow
      ? t("detailNote", { n: fmt(data.items.length), m: fmt(rows.length) })
      : "";
    fitTable();
  }

  /* ---------- CSV ---------- */
  // 表の中身 (見出し + 行) を画面と同じ並びで作る。CSV と、チェックした行のコピーに使う
  /* ---------- 選んだ範囲 (ドラッグ) / チェックした行の在庫を、拠点ごとのリストで Excel に出力 ---------- */
  // 在庫の拠点 = 店舗・Office・Event・委託先 + マレーシア (JB・KL)。Store Total・Outstanding PO・Company Total は除く
  const isStockLoc = (g) => g < data.stores.length || isMyG(g);
  const locName = (g) => (isMyG(g) ? `${groups[g]} (Malaysia)` : groups[g]);
  const visibleLocs = () => restG().filter((g) => isStockLoc(g) && colKinds(g).includes("qty"));
  function selectionForExport() {
    const { r0, r1, c0, c1 } = selRange();
    const rows = bodyRows();
    const ids = [], gs = new Set();
    for (let r = r0; r <= r1 && r < rows.length; r++) {
      const tr = rows[r];
      if (!tr.dataset.id) continue;
      ids.push(+tr.dataset.id);
      for (let c = c0; c <= c1; c++) {
        const td = tr.cells[c];
        if (td && td.dataset.g != null && isStockLoc(+td.dataset.g)) gs.add(+td.dataset.g);
      }
    }
    // 在庫の列を選んでいないとき (モデル名だけなど) は、表示中の全拠点
    const locs = gs.size ? visibleLocs().filter((g) => gs.has(g)) : visibleLocs();
    return { items: ids.map((id) => data.items[id]), locs };
  }
  // 共通の出力 (VFF・Vivo・Socks・Oleno・Coolcore)。items: [{ code, model, color, size, q: [locs と同じ並びの数] }]、locs: 拠点名
  async function exportStock({ items: all, locs, asOf, brand }) {
    const items = all.filter((it) => it.q.some((v) => v > 0)); // 選んだ拠点に在庫がない SKU (0・マイナスだけ) は出さない
    if (!items.length || !locs.length) { alert(t("exp.none")); return; }
    asOf = asOf || zortAsOf();
    const LI = locs.map((_, i) => i);
    try {
      const ExcelJS = await loadExcelJs();
      const wb = new ExcelJS.Workbook();
      const now = new Date();
      const th = (d) => d.toLocaleString("en-GB", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
      const qOf = (it, g) => it.q[g] || 0;
      const total = sum(items.flatMap((it) => LI.map((g) => Math.max(0, qOf(it, g)))));
      const border = { style: "thin", color: { argb: "FFBFC7D5" } };
      const box = { top: border, bottom: border, left: border, right: border };
      const headFill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E79" } };
      const subFill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF7" } };
      const totFill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF2CC" } };
      const meta = (ws, title) => {
        ws.addRow([brand ? `${brand} ${title}` : title]).font = { bold: true, size: 14 };
        ws.addRow(["Exported", `${th(now)} (Thai time)`]);
        ws.addRow(["Stock as of", asOf || ""]);
        ws.addRow(["Locations", locs.join(", ")]);
        ws.addRow(["SKUs / pairs", `${fmt(items.length)} SKUs · ${fmt(total)} pairs`]);
        for (let r = 2; r <= 5; r++) ws.getRow(r).getCell(1).font = { bold: true, color: { argb: "FF555555" } };
        ws.addRow([]);
      };
      const header = (ws, cols) => {
        const r = ws.addRow(cols);
        r.eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = headFill; c.border = box; c.alignment = { vertical: "middle", horizontal: "center", wrapText: true }; });
        r.height = 20;
        return r.number;
      };
      // シート 1: 拠点ごとのリスト (在庫のある SKU だけ。拠点ごとの小計・総合計)
      const ws = wb.addWorksheet("By location", { views: [{ state: "frozen", ySplit: 7 }] });
      ws.columns = [{ width: 24 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 8 }, { width: 9 }];
      meta(ws, "Stock List by Location");
      const h1 = header(ws, ["Location", "Code", "Model", "Color", "Size", "Qty"]);
      for (const g of LI) {
        const list = items.filter((it) => qOf(it, g) > 0);
        if (!list.length) continue; // 在庫のない拠点は出さない
        list.forEach((it, n) => {
          const r = ws.addRow([n === 0 ? locs[g] : "", it.code || "", it.model, it.color, it.size, qOf(it, g)]);
          r.eachCell({ includeEmpty: true }, (c) => (c.border = box));
          r.getCell(1).font = { bold: true };
          r.getCell(5).alignment = r.getCell(6).alignment = { horizontal: "center" };
        });
        const sr = ws.addRow([`${locs[g]} total`, "", "", "", `${fmt(list.length)} SKU`, sum(list.map((it) => qOf(it, g)))]);
        sr.eachCell({ includeEmpty: true }, (c) => { c.fill = subFill; c.font = { bold: true }; c.border = box; });
        sr.getCell(5).alignment = sr.getCell(6).alignment = { horizontal: "center" };
      }
      const gr = ws.addRow(["Grand total", "", "", "", "", total]);
      gr.eachCell({ includeEmpty: true }, (c) => { c.fill = totFill; c.font = { bold: true }; c.border = box; });
      gr.getCell(6).alignment = { horizontal: "center" };
      ws.autoFilter = { from: { row: h1, column: 1 }, to: { row: h1, column: 6 } };
      // シート 2: SKU × 拠点の表 (選んだ SKU すべて。0 は空欄)
      const w2 = wb.addWorksheet("By SKU", { views: [{ state: "frozen", xSplit: 4, ySplit: 7 }] });
      w2.columns = [{ width: 22 }, { width: 22 }, { width: 22 }, { width: 8 }, ...locs.map(() => ({ width: 12 })), { width: 10 }];
      meta(w2, "Stock List by SKU");
      const h2 = header(w2, ["Code", "Model", "Color", "Size", ...locs, "Total"]);
      for (const it of items) {
        const qs = LI.map((g) => qOf(it, g));
        const r = w2.addRow([it.code || "", it.model, it.color, it.size, ...qs.map((q) => q || null), sum(qs.map((q) => Math.max(0, q)))]);
        r.eachCell({ includeEmpty: true }, (c, col) => { c.border = box; if (col >= 4) c.alignment = { horizontal: "center" }; });
        r.getCell(locs.length + 5).font = { bold: true };
      }
      const t2 = w2.addRow(["Total", "", "", "", ...LI.map((g) => sum(items.map((it) => Math.max(0, qOf(it, g))))), total]);
      t2.eachCell({ includeEmpty: true }, (c, col) => { c.fill = totFill; c.font = { bold: true }; c.border = box; if (col >= 4) c.alignment = { horizontal: "center" }; });
      w2.autoFilter = { from: { row: h2, column: 1 }, to: { row: h2, column: locs.length + 5 } };
      const out = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const p2 = (n) => String(n).padStart(2, "0");
      const bk = new Date(now.getTime() + 7 * 3600000); // タイ時間
      a.download = `${brand ? `${brand}_` : ""}Stock_list_${bk.getUTCFullYear()}${p2(bk.getUTCMonth() + 1)}${p2(bk.getUTCDate())}_${p2(bk.getUTCHours())}${p2(bk.getUTCMinutes())}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      console.error(err);
      alert(t("xlsx.fail"));
    }
  }
  const thTime = (d) => d.toLocaleString("en-GB", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  // VFF の行・拠点 (列グループ番号) → 共通の出力
  const exportStockList = (items, gs) => exportStock({
    brand: "VFF",
    items: items.map((it) => ({ code: it.code, model: shortModel(it.model), color: it.color, size: it.size, q: gs.map((g) => rowQty(it)[g] || 0) })),
    locs: gs.map(locName),
  });
  const zortAsOf = () => (shownZort ? `${thTime(new Date(shownZort))} (Thai time, Zort)` : $("asof").textContent);
  window.EXPORT_STOCK = exportStock;
  /* ---------- 委託の表 (public/consign.json = Stock VFF Consignment の Balance) を Excel でダウンロード ---------- */
  $("dlConsign").addEventListener("click", async () => {
    const btn = $("dlConsign");
    btn.disabled = true;
    try {
      const c = CONSIGN || (await (await fetch(`consign.json?t=${Date.now()}`, { cache: "no-store" })).json());
      const ExcelJS = await loadExcelJs();
      const wb = new ExcelJS.Workbook();
      const BRANDS = [["VFF", "VFF"], ["VV", "Vivo"], ["BFJ", "Barefoot Japan"], ["OLN", "Oleno"], ["CC", "Coolcore"], ["CP", "Coolcore"], ["MTB", "Tabi"]];
      const brandOf = (code) => (BRANDS.find(([p]) => new RegExp(`^${p}\\d`).test(code)) || [, "Other"])[1];
      const nameOf = (code) => (c.names && c.names[code]) || (window.ZORT_CACHED && window.ZORT_CACHED.names[code]) || "";
      const brandCols = [...new Set(BRANDS.map(([, b]) => b)), "Other"];
      const thin = { style: "thin", color: { argb: "FFBFC7D5" } };
      const box = { top: thin, bottom: thin, left: thin, right: thin };
      const head = (ws, cols) => { const r = ws.addRow(cols); r.eachCell((x) => { x.font = { bold: true, color: { argb: "FFFFFFFF" } }; x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E79" } }; x.border = box; x.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; }); r.height = 22; return r.number; };
      const tot = (r) => r.eachCell({ includeEmpty: true }, (x) => { x.font = { bold: true }; x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF2CC" } }; x.border = box; });
      const meta = (ws, title) => {
        ws.addRow([title]).font = { bold: true, size: 14 };
        ws.addRow(["Source", "Stock VFF Consignment.xlsx (Google Drive) — Balance"]);
        ws.addRow(["Stock as of", c.date || ""]);
        ws.addRow(["Exported", `${thTime(new Date())} (Thai time)`]);
        [2, 3, 4].forEach((r) => (ws.getRow(r).getCell(1).font = { bold: true, color: { argb: "FF555555" } }));
        ws.addRow([]);
      };
      const stores = Object.entries(c.stores || {});
      // まとめ: 委託先 × ブランドの足数
      const ws = wb.addWorksheet("Summary", { views: [{ state: "frozen", ySplit: 6 }] });
      ws.columns = [{ width: 32 }, ...brandCols.map(() => ({ width: 13 })), { width: 10 }, { width: 8 }];
      meta(ws, "Consignment Stock by Partner");
      head(ws, ["Partner", ...brandCols, "Total", "SKUs"]);
      const all = brandCols.map(() => 0);
      for (const [st, m] of stores) {
        const v = brandCols.map(() => 0);
        Object.entries(m).forEach(([code, q]) => { v[brandCols.indexOf(brandOf(code))] += q; });
        v.forEach((q, i) => (all[i] += q));
        const r = ws.addRow([st, ...v.map((q) => q || null), sum(v), Object.values(m).filter((q) => q).length]);
        r.eachCell({ includeEmpty: true }, (x, col) => { x.border = box; if (col > 1) x.alignment = { horizontal: "center" }; });
      }
      tot(ws.addRow(["Total", ...all, sum(all), ""]));
      // 委託先ごとのシート
      const used = new Set(["Summary"]);
      for (const [st, m] of stores) {
        let nm = st.replace(/[\\/?*[\]:]/g, " ").slice(0, 31).trim();
        for (let n = 2; used.has(nm); n++) nm = `${nm.slice(0, 28)} ${n}`;
        used.add(nm);
        const w = wb.addWorksheet(nm, { views: [{ state: "frozen", ySplit: 6 }] });
        w.columns = [{ width: 24 }, { width: 46 }, { width: 15 }, { width: 10 }];
        meta(w, st);
        const h = head(w, ["Code", "Product", "Brand", "Balance"]);
        const list = Object.entries(m).sort((a, b) => brandCols.indexOf(brandOf(a[0])) - brandCols.indexOf(brandOf(b[0])) || a[0].localeCompare(b[0], "en"));
        for (const [code, q] of list) {
          const r = w.addRow([code, nameOf(code), brandOf(code), q]);
          r.eachCell({ includeEmpty: true }, (x) => (x.border = box));
          r.getCell(4).alignment = { horizontal: "center" };
          if (q < 0) r.getCell(4).font = { color: { argb: "FFC00000" }, bold: true };
        }
        tot(w.addRow(["Total", "", "", sum(list.map(([, q]) => q))]));
        w.autoFilter = { from: { row: h, column: 1 }, to: { row: h, column: 4 } };
      }
      const out = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = `Consignment_stock_${String(c.date || "").replace(/-/g, "")}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      console.error(err);
      alert(t("xlsx.fail"));
    } finally { btn.disabled = false; }
  });
  $("selXlsx").addEventListener("click", () => {
    if ($("selBar").dataset.owner === "other") { window.OTHER_SHEET.exportSel(); return; } // Vivo・Socks・Oleno・Coolcore の表
    if (sel) { const { items, locs } = selectionForExport(); exportStockList(items, locs); }
  });
  /* ---------- 列のハイライト (見出しを押す) → 「Export Excel」のバー。表示中の表のハイライトした拠点を出力 ---------- */
  // 表ごとの出力元: 表示中の view の id → () => ({ label, run, clear }) か null
  const expSources = (window.EXPORT_SOURCES = window.EXPORT_SOURCES || {});
  function updateExportBar() {
    const v = [...document.querySelectorAll("section.view")].find((x) => !x.hidden);
    const info = v && expSources[v.id] ? expSources[v.id]() : null;
    $("expBar").hidden = !info;
    if (info) $("expBarN").textContent = info.label;
    $("expBar")._info = info;
  }
  window.EXPORT_BAR_UPDATE = updateExportBar;
  $("expXlsx").addEventListener("click", () => { const i = $("expBar")._info; if (i) i.run(); });
  $("expClear").addEventListener("click", () => { const i = $("expBar")._info; if (i) i.clear(); updateExportBar(); });
  // VFF: ハイライトした列のうち、在庫の拠点の列 → その拠点。行にチェックがあればその行だけ、なければ表示中の全行
  const hlLocs = () => {
    const tr = $("tbody").querySelector("tr[data-id]");
    if (!tr || !hlCols.size) return [];
    const gs = new Set();
    hlCols.forEach((c) => { const td = tr.cells[c]; if (td && td.dataset.g != null && isStockLoc(+td.dataset.g)) gs.add(+td.dataset.g); });
    return visibleLocs().filter((g) => gs.has(g));
  };
  expSources["view-table"] = () => {
    const gs = hlLocs();
    if (!gs.length) return null;
    const rows = selectedItems().length ? selectedItems() : shown;
    return {
      label: t("exp.label", { l: fmt(gs.length), r: fmt(rows.length) }),
      run: () => exportStockList(rows, gs),
      clear: () => { hlCols.clear(); paintCols(); },
    };
  };
  $("rowXlsx").addEventListener("click", () => exportStockList(selectedItems(), visibleLocs()));
  function tableMatrix(rows) {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const LBL = { qty: "Quantity", ret: "Return", rate: "Monthly avg sales", sales: "Sales this year", mos: "Months of stock" };
    // 画面と同じ並び: オフィスの表の列 → Company Total → Order → Office・店舗…
    const order = [ctIdx(), ...restG()];
    const ILBL = (c) => (c.grp === "Sales" ? `Sales ${c.h}` : c.grp === "Size" ? `Size ${c.h}` : c.h);
    const head = ["Code", "Model", "Color", "Size", ...infoCols().map(ILBL),
      ...colKinds(order[0]).map((k) => `${groups[order[0]]} ${LBL[k]}`), "Order",
      ...order.slice(1).flatMap((i) => colKinds(i).map((k) => `${groups[i]} ${LBL[k]}`))];
    const body = rows.map((it) => {
      const q = rowQty(it), rt = rowRet(it);
      const gv = (g) => colKinds(g).map((k) => {
        const r = rowRate(it, g), m = mos(q[g], r);
        return k === "qty" ? q[g] : k === "ret" ? rt[g] ?? "" : k === "rate" ? (r == null ? "" : +r.toFixed(1)) : k === "sales" ? (rowSalesTotal(it) ?? "") : (m == null ? "" : +m.toFixed(1));
      });
      return [it.code, it.model, it.color, it.size,
        ...infoCols().map((c) => { const v = infoVal(it, c.k); return v == null ? "" : c.k === "zp" ? +Number(v).toFixed(1) : v; }),
        ...gv(order[0]), orders[okey(it)] || "", ...order.slice(1).flatMap(gv)];
    });
    return [head, ...body];
  }
  const downloadCsv = (matrix, name) => {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = "\ufeff" + matrix.map((r) => r.map(q).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("dlCsv").addEventListener("click", () => {
    downloadCsv(tableMatrix(filtered()), `stock_${(data.asOfDate || "").replace(/\//g, "")}.csv`);
  });

  /* ---------- Excel 出力 (Return 入力を反映、元の Excel と同じ書式) ---------- */
  let excelJsLoading = null;
  const loadExcelJs = () => excelJsLoading || (excelJsLoading = new Promise((resolve, reject) => {
    if (window.ExcelJS) return resolve(window.ExcelJS);
    const sc = document.createElement("script");
    sc.src = "vendor/exceljs.min.js";
    sc.onload = () => resolve(window.ExcelJS);
    sc.onerror = () => { excelJsLoading = null; reject(new Error("exceljs load failed")); };
    document.head.appendChild(sc);
  }));

  async function exportExcel() {
    const btn = $("dlXlsxOut");
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = t("xlsx.creating");
    try {
      const ExcelJS = await loadExcelJs();
      const items = filtered();
      const now = new Date();
      const stamp = now.toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("VFF Shoes Stock", { views: [{ state: "frozen", ySplit: 4 }] });

      const NAVY = "FF1F4E78", GOLD = "FFBF8F00", RETFILL = "FFFFF2CC", TOTFILL = "FFD9E1F2", LINE = "FFD9D9D9";
      const NF = "#,##0;\\(#,##0\\);\\-";
      const fill = (argb) => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
      const white = { style: "thin", color: { argb: "FFFFFFFF" } };
      const headBorder = { top: white, left: white, bottom: white, right: white };

      // 列の並び: Code, Model, Color, Size, [拠点ごとに Quantity (+ Return)], Store Total, Company Total
      const layout = []; // { g, kind: "rate" | "qty" | "mos" | "ret" }
      groups.forEach((_, g) => colKinds(g).forEach((kind) => layout.push({ g, kind })));
      ws.columns = [
        { width: COL_W.code }, { width: COL_W.model }, { width: COL_W.color }, { width: COL_W.size },
        ...layout.map((c) => ({ width: c.kind === "qty" ? (!hasRet(c.g) && c.g >= data.stores.length ? 15.5 : COL_W.qty) : COL_W[c.kind] })),
        { width: 10 }, // Order
        ...infoCols().map(() => ({ width: 11 })), // オフィスの表の列 (Import / Sales / Balance / Order Import / サイズ別)
      ];
      const ordCol = 5 + layout.length;
      const lastCol = ordCol + infoCols().length;

      ws.getCell(1, 1).value = data.title;
      ws.getCell(1, 1).font = { name: "Calibri", size: 14, bold: true };
      ws.getRow(1).height = 18.5;
      ws.getCell(2, 1).value = `${data.asOf}   —   Returns applied / exported ${stamp}`;
      {
        const labels = groupLabels();
        layout.forEach((col, k) => {
          if (labels[col.g] != null && (k === 0 || layout[k - 1].g !== col.g)) {
            const cell = ws.getCell(2, 5 + k);
            cell.value = labels[col.g];
            cell.font = { name: "Calibri", size: 11, bold: true };
          }
        });
      }

      // 見出し 3〜4 行目
      ["Code", "Model", "Color", "Size"].forEach((h, k) => {
        ws.mergeCells(3, k + 1, 4, k + 1);
        ws.getCell(3, k + 1).value = h;
      });
      let c = 5;
      const XLBL = { qty: "Quantity", ret: "Return", rate: t("col.rate"), sales: t("col.sales"), mos: t("col.mos") };
      groups.forEach((g, gi) => {
        const kinds = colKinds(gi);
        if (!kinds.length) return;
        if (kinds.length > 1) ws.mergeCells(3, c, 3, c + kinds.length - 1);
        ws.getCell(3, c).value = g;
        kinds.forEach((k, j) => (ws.getCell(4, c + j).value = XLBL[k]));
        c += kinds.length;
      });
      ws.mergeCells(3, ordCol, 4, ordCol);
      ws.getCell(3, ordCol).value = "Order";
      infoCols().forEach((c, n) => {
        ws.mergeCells(3, ordCol + 1 + n, 4, ordCol + 1 + n);
        ws.getCell(3, ordCol + 1 + n).value = c.grp === "Sales" ? `Sales ${c.h}` : c.grp === "Size" ? `Size ${c.h}` : c.h;
      });
      for (let r = 3; r <= 4; r++) {
        ws.getRow(r).height = 20;
        for (let k = 1; k <= lastCol; k++) {
          const cell = ws.getCell(r, k);
          const kind = r === 4 && layout[k - 5] ? layout[k - 5].kind : null;
          cell.fill = fill(kind === "ret" ? GOLD : kind === "rate" || kind === "mos" || kind === "sales" ? "FF2F75B5" : NAVY);
          cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
          cell.alignment = { horizontal: "center", vertical: "middle" };
          cell.border = headBorder;
        }
      }

      // 明細
      const bottom = { bottom: { style: "thin", color: { argb: LINE } } };
      items.forEach((it, n) => {
        const r = 5 + n;
        const q = rowQty(it), rt = rowRet(it);
        const vals = [it.code || null, it.model, it.color, it.size,
          ...layout.map((col) => {
            const rr = rowRate(it, col.g), m = mos(q[col.g], rr);
            return col.kind === "qty" ? q[col.g] : col.kind === "ret" ? rt[col.g] || null
              : col.kind === "rate" ? (rr == null ? null : +rr.toFixed(3)) : col.kind === "sales" ? rowSalesTotal(it)
              : (m == null ? null : +m.toFixed(1));
          }), orders[okey(it)] || null,
          ...infoCols().map((c) => { const v = infoVal(it, c.k); return v == null ? null : c.k === "zp" ? +Number(v).toFixed(1) : v; })];
        const row = ws.getRow(r);
        row.values = vals;
        vals.forEach((_, k) => {
          const cell = row.getCell(k + 1);
          const col = layout[k - 4];
          cell.border = bottom;
          cell.font = { name: "Calibri", size: 11 };
          if (k >= 3) cell.alignment = { horizontal: "center" };
          if (!col) return;
          cell.numFmt = col.kind === "rate" ? "0.0;(0.0);-" : col.kind === "mos" ? "0.0;(0.0);-" : NF;
          const isTotal = col.g >= data.stores.length;
          if (col.kind === "ret" && !isTotal) {
            cell.fill = fill(RETFILL);
            cell.font = { name: "Calibri", size: 11, color: { argb: "FF0000FF" } };
          }
          if (isHl(it, col.g, col.kind === "ret" ? "ret" : "qty") && (col.kind === "ret" || col.kind === "qty")) cell.fill = fill("FFFFFF00");
          if (isTotal) cell.font = { name: "Calibri", size: 11, bold: true };
        });
      });

      // Total 行
      const tot = totalsOf(items);
      const tr = ws.getRow(5 + items.length);
      tr.values = ["Total", null, null, null, ...layout.map((col) => {
        const m = mos(tot.qty[col.g], tot.rate[col.g]);
        return col.kind === "qty" ? tot.qty[col.g] : col.kind === "ret" ? tot.ret[col.g]
          : col.kind === "rate" ? +(tot.rate[col.g] || 0).toFixed(3) : col.kind === "sales" ? tot.sales[col.g]
          : (m == null ? null : +m.toFixed(1));
      }), tot.order, ...infoCols().map((c) => tot.info[c.k])];
      for (let k = 1; k <= lastCol; k++) {
        const cell = tr.getCell(k);
        const col = layout[k - 5];
        cell.fill = fill(TOTFILL);
        cell.font = { name: "Calibri", size: 11, bold: true };
        cell.border = { top: { style: "thin", color: { argb: LINE } } };
        if (k >= 4) {
          cell.alignment = { horizontal: "center" };
          cell.numFmt = col && col.kind === "rate" ? "0.0;(0.0);-" : col && col.kind === "mos" ? "0.0;(0.0);-" : NF;
        }
      }

      // 2 枚目: 入力された返品の一覧
if (RETURNS_ON) {
            const rs = wb.addWorksheet("Returns");
      rs.columns = [
        { header: "Code", width: COL_W.code }, { header: "Model", width: COL_W.model },
        { header: "Color", width: COL_W.color }, { header: "Size", width: COL_W.size },
        { header: "Store", width: 24 }, { header: "Return", width: 10 }, { header: "Status", width: 16 },
      ];
      rs.getRow(1).eachCell((cell) => {
        cell.fill = fill(NAVY);
        cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
        cell.alignment = { horizontal: "center" };
      });
      data.items.forEach((it) => data.stores.forEach((s, i) => {
        const v = hasRet(i) ? returns[rkey(it, i)] : 0;
        if (v) rs.addRow([it.code || null, it.model, it.color, it.size, s, v, t("recv.transit")]);
        const rv = hasRet(i) ? received[rkey(it, i)] : 0;
        if (rv) rs.addRow([it.code || null, it.model, it.color, it.size, s, rv, t("recv.done")]);
      }));
      if (rs.rowCount === 1) rs.addRow([t("xlsx.noReturns")]);
      rs.views = [{ state: "frozen", ySplit: 1 }];
      }

      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
      a.download = `VFF_Stock_with_returns_${ymd}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) {
      console.error(err);
      alert(t("xlsx.fail"));
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }
  $("dlXlsxOut").addEventListener("click", exportExcel);

  /* ---------- 月平均販売・在庫月数の表示切り替え ---------- */
  $("showRate").checked = showRate;
  $("showRate").addEventListener("change", (e) => {
    showRate = e.target.checked;
    try { localStorage.setItem("showRate", showRate ? "1" : "0"); } catch (_) {}
    renderFrame(data);
    render();
  });

  /* ---------- controls ---------- */
  const bind = (id, key, ev = "change") => $(id).addEventListener(ev, (e) => { state[key] = e.target.value; render(); });
  bind("q", "q", "input");
  bind("fStock", "stock");
  bind("fSort", "sort");
  const toggleStock = (v) => {
    state.stock = state.stock === v ? "" : v;
    $("fStock").value = state.stock;
    render();
    if (state.stock) showView("table", { scroll: true });
  };
  $("kpiOutBtn").addEventListener("click", () => toggleStock("out"));
  $("kpiLowBtn").addEventListener("click", () => toggleStock("low"));
  $("reset").addEventListener("click", () => {
    Object.assign(state, { q: "", stock: "", sort: "" });
    colFilters.text = {};
    colFilters.num = {};
    if (locHidden.size) { locHidden.clear(); renderFrame(data); }
    ["q", "fStock", "fSort"].forEach((id) => ($(id).value = ""));
    render();
  });

  /* ---------- 言語 ---------- */
  function applyStaticTexts() {
    const d = data;
    // Zort につながっているときは、タイトルの下に Zort の読み込み時刻を出す
    $("asof").textContent = d.zort ? t("zort.asof", { t: zortLabel() }) : d.asOfDate ? t("asof", { d: d.asOfDate }) : d.asOf;
    const src = d.officeSource ? t("foot.src", { s: d.source, o: d.officeSource }) : d.source;
    $("foot").textContent = t("foot", { src }) + (d.allocSource ? " " + t("foot.alloc", { n: fmt(d.allocMoved) }) : "")
      + (d.eventSource ? " " + t("foot.event", { n: fmt(d.eventMoved) }) : "")
      + (d.eventStock ? " " + t("foot.eventStock", { c: d.eventStock.cutoff, s: fmt(d.eventStock.start), o: fmt(d.eventStock.sold), r: fmt(d.eventStock.remain) }) : "")
      + (d.salesRate ? " " + t("foot.rate", { p: Object.entries(d.salesRate.months).filter(([s]) => d.stores.includes(s)).map(([s, v]) => `${s === "Office" ? "Office (Online)" : s} ${v[0]}〜${v[1]} (${v[2]})`).join(" / ") }) : "")
      + (d.zort ? " " + t("foot.zort", { l: d.zort.locs.join(", ") }) : "")
      + ((d.adjustments || []).length ? " " + t("foot.adjust", { n: fmt(d.adjustments.length), list: d.adjustments.map((r) => `${r.date} ${r.store} ${r.code} ${r.qty > 0 ? "+" : ""}${r.qty}`).join(" / ") }) : "")
      + (d.counts || []).map((c) => " " + t("foot.counts", { s: c.store, src: c.source, n: fmt(c.items), b: fmt(c.before), a: fmt(c.after) })).join("")
      + (d.returnsSeed ? " " + t("foot.returnsSeed", { s: d.returnsSeed.source, n: fmt(Object.keys(d.returnsSeed.returns).length), q: fmt(sum(Object.values(d.returnsSeed.returns))) }) : "")
      + (d.generatedAt ? " " + t("foot.generated", { d: d.generatedAt }) : "");
    const an = $("allocNote");
    an.hidden = !d.allocSource;
    if (d.allocSource) an.textContent = t("alloc.note", { n: fmt(d.allocMoved) });
  }
  function fillSortOptions() {
    const sel = $("fSort");
    const cur = sel.value;
    [...sel.options].slice(1).forEach((o) => o.remove());
    const d = data;
    const totals = d.officeIndex != null ? [["total", "Company Total Stock"]] : [["total", "Total"]];
    const opts = [...d.stores.map((s, i) => [String(i), s]), ...totals];
    fillSelect(sel, opts.map((o) => o[0]), opts.map((o) => t("f.sortBy", { name: o[1] })));
    sel.value = cur;
  }
  window.I18N.onChange(() => {
    applyTheme();
    if (!data) return;
    applyStaticTexts();
    fillSortOptions();
    closePop();
    renderFrame(data);
    render();
    updateReturnInfo();
    updateOrderInfo();
    renderZero();
    if ($("ordDlg").open) renderOrdHistory();
    applyToggles();
  });

  /* ---------- Zort ---------- */
  function applyZort(d, z) {
    // 列を 1 つ差し込む (数量・Return・月販の配列もずらす)
    const insertCol = (pos, name) => {
      d.stores.splice(pos, 0, name);
      d.items.forEach((it) => {
        it.qty.splice(pos, 0, 0);
        it.ret.splice(pos, 0, null);
        if (Array.isArray(it.rate)) it.rate.splice(pos, 0, null);
      });
      if (d.officeIndex != null && d.officeIndex >= pos) d.officeIndex++;
      if (d.eventIndex != null && d.eventIndex >= pos) d.eventIndex++;
      d.nonStore = (d.nonStore || []).map((i) => (i >= pos ? i + 1 : i));
      return pos;
    };
    const locs = [];
    // VFF の在庫がない倉庫は VFF の表に出さない (Vivo の表には出る)
    // Siam Discovery と Central CL は consign.json の数 (applyConsign。最後に把握している在庫 + 発送 − 販売) を使い、Zort の倉庫の数は使わない
    const VFF_SKIP = ["Thaniya", "Siam Discovery", "Central CL (Department)"];
    // 拠点名に (BFT)・(EDV) が付く別の列は、VFF の在庫 (靴下を除く) があるときだけ出す
    const hasVff = (loc) => Object.entries(loc.stock).some(([sku, q]) => q && sku.startsWith("VFF") && !window.IS_SOCKS(z.names[sku]));
    for (const loc of z.locations) {
      if (VFF_SKIP.includes(loc.name) || (loc.extra && !hasVff(loc))) continue;
      let k = d.stores.indexOf(loc.name);
      if (k < 0 && loc.kind === "event" && d.eventIndex != null && !locs.includes(d.stores[d.eventIndex])) {
        d.stores[d.eventIndex] = loc.name; // Event Asok の列を Zort のイベント倉庫 (Event 1) の列にする
        k = d.eventIndex;
      }
      if (k < 0) {
        // 店舗はイベント列の前、その他 (Online・Outlet など) は最後に追加
        k = insertCol(loc.kind === "store" && d.eventIndex != null ? d.eventIndex : d.stores.length, loc.name);
        if (loc.kind !== "store") d.nonStore = [...(d.nonStore || []), k];
      }
      locs.push(loc.name);
      (d.zortAcc = d.zortAcc || {})[loc.name] = loc.accounts || []; // この列の在庫を読んだ Zort のアカウント (見出しの色分け)
      const m = loc.stock;
      d.items.forEach((it) => { if (it.code) it.qty[k] = m[it.code] || 0; });
    }
    // Zort にだけある商品は行を追加する (同じモデル・カラーの行の後ろ)
    const codes = new Set(d.items.map((it) => it.code).filter(Boolean));
    for (const loc of z.locations) {
      const k = d.stores.indexOf(loc.name);
      if (k < 0 || !locs.includes(loc.name)) continue; // Zort の数を使わない拠点 (Siam・Central CL は棚卸の数) には書き込まない
      for (const [sku, q] of Object.entries(loc.stock)) {
        if (!q || !sku.startsWith("VFF") || window.IS_SOCKS(z.names[sku])) continue; // 靴下は Socks シートに出す
        let it = codes.has(sku) ? d.items.find((x) => x.code === sku) : null;
        if (!it) {
          const mm = /^(.*)\((\w+),\s*(.+)\)\s*$/.exec(z.names[sku] || "");
          if (!mm) continue;
          it = { code: sku, model: mm[1].trim(), color: mm[3].trim(), size: mm[2], qty: d.stores.map(() => 0), ret: d.stores.map(() => null), rate: null, rateEvent: null };
          let pos = -1;
          d.items.forEach((x, i) => { if (x.model === it.model && (x.color === it.color || pos < 0)) pos = i; });
          d.items.splice(pos < 0 ? d.items.length : pos + 1, 0, it);
          codes.add(sku);
        }
        it.qty[k] = q;
      }
    }
    // Zort の商品マスタにあって、どの倉庫にも在庫がない商品も行を出す (Order を入力できるように)
    // 靴下 (Socks シート)・T シャツなど靴以外、商品名から モデル/サイズ/カラー が読めない古い登録は除く
    for (const [sku, name] of Object.entries(z.names || {})) {
      if (codes.has(sku) || !sku.startsWith("VFF") || window.IS_SOCKS(name) || /t-?shirt/i.test(name)) continue;
      const mm = /^(.*)\(([A-Z]{0,2}\d+(?:\.\d+)?),\s*(.+)\)\s*$/.exec(name);
      if (!mm) continue;
      d.items.push({ code: sku, model: mm[1].trim(), color: mm[3].trim(), size: mm[2], qty: d.stores.map(() => 0), ret: d.stores.map(() => null), rate: null, rateEvent: null, _catalog: true });
      codes.add(sku);
    }
    d.zort = { fetchedAt: z.fetchedAt, locs, unmapped: [] };
  }

  // 委託先の在庫 (public/consign.json = Stock VFF Consignment.xlsx の Balance。scripts/consign.py)
  // Central CL (Department) は委託の表の Central Chidlom (Department) シートの数で置き換える。委託先ごとの列 (Details で表示) を足し、Company Total に入れる (Store Total には入れない)
  let CONSIGN = null;
  function applyConsign(d) {
    if (!CONSIGN || d.officeIndex == null) return;
    const byCode = new Map(d.items.filter((it) => it.code).map((it) => [it.code, it]));
    for (const [store, m] of Object.entries(CONSIGN.stores || {})) {
      const vff = Object.entries(m).filter(([code]) => code.startsWith("VFF"));
      if (!vff.some(([, q]) => q)) continue;
      let k = d.stores.indexOf(store);
      if (k < 0) {
        d.stores.push(store);
        d.items.forEach((it) => { it.qty.push(0); if (Array.isArray(it.ret)) it.ret.push(null); if (Array.isArray(it.rate)) it.rate.push(null); });
        k = d.stores.length - 1;
        d.nonStore = [...(d.nonStore || []), k];
      }
      d.items.forEach((it) => { if (it.code) it.qty[k] = 0; });
      if (d.zortAcc) delete d.zortAcc[store]; // 委託の表の数に置き換えた列は Zort (BFT) の色にしない
      for (const [code, q] of vff) {
        let it = byCode.get(code);
        if (!it) {
          // 商品名: Zort の商品マスタ → なければ委託の表の商品名 (Zort に登録のない品番。例: VFF0002(BL/YL/PP,W37))
          const name = (window.ZORT_CACHED && window.ZORT_CACHED.names[code]) || (CONSIGN.names && CONSIGN.names[code]) || "";
          const mm = /^(.*)\(([A-Z]{0,2}\d+(?:\.\d+)?),\s*(.+)\)\s*$/.exec(name);
          if (!mm || window.IS_SOCKS(name)) continue;
          it = { code, model: mm[1].trim(), color: mm[3].trim(), size: mm[2], qty: d.stores.map(() => 0), ret: d.stores.map(() => null), rate: null, rateEvent: null };
          d.items.push(it);
          byCode.set(code, it);
        }
        it.qty[k] = q;
      }
    }
  }

  if (!RETURNS_ON) document.body.classList.add("no-returns");

  /* ---------- Zort の読み込み状態の注意書き (全員が同じ数を見ているかが分かるように) ---------- */
  function updateZortWarn() {
    const el = $("zortWarn");
    const st = window.ZORT_STATUS || { ok: true };
    const at = shownZort ? window.ZORT_TIME(shownZort) : null;
    const old = shownZort && Date.now() - Date.parse(shownZort) > 30 * 60000; // 30 分以上更新されていない
    let msg = "", reload = false;
    if (window.ZORT_NEW_VERSION) { msg = t("zort.newVer"); reload = true; }
    else if (data && !shownZort && st.ok === false) { msg = t("zort.offlineExcel"); reload = true; }
    else if (st.ok === false && at) { msg = t("zort.offline", { t: at }); reload = true; }
    else if ((st.stale || old) && at) msg = t("zort.stale", { t: at });
    el.hidden = !msg;
    el.innerHTML = msg ? `${esc(msg)}${reload ? ` <button type="button" class="ghost small" id="zortReload">${esc(t("zort.reload"))}</button>` : ""}` : "";
  }
  window.addEventListener("zort-status", updateZortWarn);
  setInterval(updateZortWarn, 60000);
  document.addEventListener("click", (e) => { if (e.target.id === "zortReload") location.reload(); });
  // 新しい版が出たときに自動で読み込み直してよいか (入力中・未保存なら待つ)
  window.APP_CAN_RELOAD = () => {
    const a = document.activeElement;
    return !(a && a.matches && a.matches("input:not([type=search]), textarea")) && !(data && (isDirty() || ordDirty())) && !($("ordDlg").open || $("recvDlg").open);
  };

  // 拠点の列を並べ替える (数量・Return・月販の配列と、Office・イベントなどの列番号も一緒に動かす)
  function moveStore(d, name, to) {
    const from = d.stores.indexOf(name);
    if (from < 0 || from === to) return;
    const mv = (arr) => { if (!Array.isArray(arr) || arr.length < d.stores.length) return; const [x] = arr.splice(from, 1); arr.splice(to, 0, x); };
    const idx = (i) => (i === from ? to : from < to ? (i > from && i <= to ? i - 1 : i) : (i >= to && i < from ? i + 1 : i));
    d.items.forEach((it) => { mv(it.qty); mv(it.ret); mv(it.rate); });
    if (d.totalRow) { mv(d.totalRow.qty); mv(d.totalRow.ret); }
    mv(d.stores);
    if (d.officeIndex != null) d.officeIndex = idx(d.officeIndex);
    if (d.eventIndex != null) d.eventIndex = idx(d.eventIndex);
    d.nonStore = (d.nonStore || []).map(idx);
  }

  /* ---------- load ---------- */
  // 毎回かならず最新の在庫データを読む (ブラウザや配信側に古いデータが残っていても使わない)
  // Zort: 前回の Zort の数 (このブラウザに保存) ですぐ表示し、最新の Zort の数が届いたら表示し直す
  let base = null;       // stock.json そのもの (Zort を当てる前)
  let shownZort = null;  // 表示中の Zort の読み込み時刻
  // 取引が終わった拠点は在庫表から列ごと除く (Store Total・Company Total にも入れない)。Return は店舗名で保存しているので列がずれない
  const ENDED_STORES = [];
  function dropStores(d) {
    // Central CL・Siam Discovery は consign.json の数 (scripts/store_latest.py: 最後に把握している在庫 + 発送 − 販売) で上書きするので、以前の棚卸の注記は出さない
    d.counts = (d.counts || []).filter((c) => c.store !== "Central CL (Department)" && c.store !== "Siam Discovery");
    for (const name of ENDED_STORES) {
      const k = d.stores.indexOf(name);
      if (k < 0) continue;
      d.stores.splice(k, 1);
      d.items.forEach((it) => ["qty", "ret", "rate", "rateEvent"].forEach((f) => { if (Array.isArray(it[f])) it[f].splice(k, 1); }));
      if (d.totalRow) ["qty", "ret"].forEach((f) => { if (Array.isArray(d.totalRow[f])) d.totalRow[f].splice(k, 1); });
      ["officeIndex", "eventIndex"].forEach((f) => { if (d[f] != null && d[f] > k) d[f]--; });
      d.nonStore = (d.nonStore || []).filter((i) => i !== k).map((i) => (i > k ? i - 1 : i));
      d.counts = (d.counts || []).filter((c) => c.store !== name);
    }
  }
  // 販売が終わったモデル・カラー: 在庫のあるサイズだけ表に出す (m = モデル、c = カラー、g = M/W。名前は記号を除いた小文字)
  const HIDE_EMPTY = [
    { m: "cvthemp" }, { m: "spyridonevo" }, { m: "vaqua" },
    { m: "vrun", c: ["ivoryyellow", "blackyellow"], g: "M" },
    { m: "vrun", c: ["deeplakeivory", "limeblue", "blueblue", "blackyellowpurple"], g: "W" },
    { m: "vtrain20", c: ["blackyellow"], g: "M" }, { m: "vtrek", c: ["blackblack"], g: "W" },
  ];
  // 表に出さない: Alitza Loop (在庫はない。経理の処理待ち)・V-Alpha Black のウィメンズ
  const DROP_ITEMS = [{ m: "alitzaloop" }, { m: "valpha", c: ["black"], g: "W" }];
  const itemRule = (r, it) => osKey(shortModel(it.model)) === r.m && (!r.c || r.c.includes(osKey(it.color))) && (!r.g || String(it.size)[0] === r.g);

  function show(z) {
    const d = JSON.parse(JSON.stringify(base));
    data = d;
    dropStores(d);
    if (z) applyZort(d, z);
    applyConsign(d);
    moveStore(d, "Paradise Park", d.officeIndex != null ? d.officeIndex + 1 : 0); // 並び: Office → Paradise Park → K Village → Central CL → …
    // 靴下は Socks シートに出すので除き、モデル名のアルファベット順に並べる (同じモデルの中は元の並び: カラー・サイズ順)
    d.items = d.items.filter((it) => !window.IS_SOCKS(it.model));
    // Outstanding PO をモデル・カラー・サイズで行に当てる (在庫一覧にない モデル・カラー・サイズ は行を追加する)
    if (PO && d.officeIndex != null) {
      const nk = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const key = (m, c, sz) => `${nk(shortModel(m))}|${nk(c)}|${sz}`;
      const byKey = new Map();
      d.items.forEach((it) => { const k = key(it.model, it.color, it.size); if (!byKey.has(k)) byKey.set(k, it); });
      for (const p of PO.items) {
        let it = byKey.get(key(p.model, p.color, p.size));
        if (!it) {
          it = { code: null, model: p.model, color: p.color, size: p.size, qty: d.stores.map(() => 0), ret: d.stores.map(() => null), rate: null, rateEvent: null };
          d.items.push(it);
          byKey.set(key(p.model, p.color, p.size), it);
        }
        it._po = (it._po || 0) + p.qty;
        it._poLines = [...(it._poLines || []), ...p.lines];
      }
    }
    // マレーシアの在庫を行に当てる。品番の付け方がタイと違うことがある (例: VFF0021 はタイでは Graspifier、マレーシアでは Groundsplay LS) ので、
    // 品番が同じでもモデル名が違えば別の商品とみなし、モデル名・カラー・サイズで当てる。どれにも当たらなければマレーシアの名前で行を足す
    if (MY && d.officeIndex != null) {
      const nk = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const sameModel = (it, x) => { const a = nk(shortModel(it.model)), b = nk(x.model); return a === b || (b.length > 3 && nk(it.model).includes(b)); };
      const nameKey = (m, c, sz) => `${nk(m)}|${nk(c)}|${nk(sz)}`;
      const byCode = new Map(d.items.filter((it) => it.code).map((it) => [it.code, it]));
      const byName = new Map();
      d.items.forEach((it) => { const k = nameKey(shortModel(it.model), it.color, it.size); if (!byName.has(k)) byName.set(k, it); });
      // マレーシアとタイでカラー名が違う商品 (マレーシアの名前 → タイの名前)
      const MY_COLOR = { "groundsplayls|black": "Total Black" };
      for (const x0 of MY.items) {
        const x = { ...x0, color: MY_COLOR[`${nk(x0.model)}|${nk(x0.color)}`] || x0.color };
        const c = byCode.get(x.sku);
        let it = c && sameModel(c, x) ? c : byName.get(nameKey(x.model, x.color, x.size));
        if (!it) {
          if (!x.jb && !x.kl) continue;
          it = { code: null, _mycode: x.sku, model: `VFF ${x.model}`, color: x.color, size: x.size, qty: d.stores.map(() => 0), ret: d.stores.map(() => null), rate: null, rateEvent: null };
          d.items.push(it);
          byName.set(nameKey(x.model, x.color, x.size), it);
        }
        it._jb = (it._jb || 0) + x.jb;
        it._kl = (it._kl || 0) + x.kl;
      }
    }
    // 同じ モデル・カラー・サイズ の行 (品番の書き方違い: IV/G と IV/GN、BK と BK26、マレーシア側の品番など) は 1 行にまとめる
    {
      const nk = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const dkey = (it) => `${nk(shortModel(it.model))}|${nk(it.color)}|${nk(it.size)}`;
      const addArr = (a, b) => (a || b ? (a || b).map((_, i) => (a && a[i] != null) || (b && b[i] != null) ? ((a && a[i]) || 0) + ((b && b[i]) || 0) : null) : a);
      const first = new Map();
      d.items = d.items.filter((it) => {
        const k = dkey(it);
        const m = first.get(k);
        if (!m) { first.set(k, it); return true; }
        if (!m.code && it.code) m.code = it.code;
        if (it.code && it.code !== m.code) m._codes = [...(m._codes || []), it.code];
        m.qty = addArr(m.qty, it.qty);
        m.ret = addArr(m.ret, it.ret);
        m.rate = addArr(m.rate, it.rate);
        if (it.rateEvent != null) m.rateEvent = (m.rateEvent || 0) + it.rateEvent;
        if (it.totalQty != null) m.totalQty = (m.totalQty || 0) + it.totalQty;
        if (it.totalRet != null) m.totalRet = (m.totalRet || 0) + it.totalRet;
        if (it._po) { m._po = (m._po || 0) + it._po; m._poLines = [...(m._poLines || []), ...(it._poLines || [])]; }
        if (it._jb) m._jb = (m._jb || 0) + it._jb;
        if (it._kl) m._kl = (m._kl || 0) + it._kl;
        return false;
      });
    }
    // 並び: モデル → 性別 (M → W) → カラー (最初に出てきた順。品番のカラー部分で分ける) → サイズ (小さい順)
    const mkey = (it) => shortModel(it.model).toLowerCase();
    const ckey = (it) => (it.code ? it.code.split(",")[0] : it.color);
    const cfirst = new Map();
    d.items.forEach((it, i) => { const k = `${mkey(it)}|${ckey(it)}`; if (!cfirst.has(k)) cfirst.set(k, i); });
    d.items = d.items.slice().sort((a, b) => {
      const sa = sizeKey(a.size), sb = sizeKey(b.size);
      return mkey(a).localeCompare(mkey(b), "en") || String(sa[0]).localeCompare(String(sb[0]))
        || cfirst.get(`${mkey(a)}|${ckey(a)}`) - cfirst.get(`${mkey(b)}|${ckey(b)}`) || sa[1] - sb[1];
    });
    // どの拠点にも在庫が 1 足もないカラー (そのカラーの全サイズが 0。モデルごと 0 の場合も含む) は「在庫0」シートに移す
    // カラーは品番のカラー部分で分ける (表示名が同じでも品番が違えば別のカラー)
    const gkey = (it) => `${it.model}|${ckey(it)}`;
    const live = new Set(d.items.filter((it) => it.qty.some((q) => q) || it._po || it._jb || it._kl).map(gkey));
    d.zeroItems = d.items.filter((it) => !live.has(gkey(it)));
    d.items = d.items.filter((it) => live.has(gkey(it)));
    // 販売が終わったモデル・カラーは在庫のあるサイズだけ出す (HIDE_EMPTY)。DROP は表から除く (2026/12)
    // モデル名を押すと、出していないサイズも含めた販売実績を出す (openModelHist。d.allItems を使う)
    d.allItems = [...d.items, ...d.zeroItems].filter((it) => !DROP_ITEMS.some((r) => itemRule(r, it)));
    const hasStock = (it) => it.qty.some((q) => q) || it._po || it._jb || it._kl;
    d.items = d.items.filter((it) => !DROP_ITEMS.some((r) => itemRule(r, it)) && (hasStock(it) || !HIDE_EMPTY.some((r) => itemRule(r, it))));
    d.zeroItems = d.zeroItems.filter((it) => !DROP_ITEMS.some((r) => itemRule(r, it)));
    // オフィスの在庫管理表の列を モデル・カラー・サイズ で当てる
    if (OS) {
      const rows = new Map(OS.rows.map((r) => [`${osKey(r.model)}|${osKey(r.color)}|${r.size}`, r]));
      // 同じ名前の行が 2 つある商品 (品番違い) は、合計が二重にならないよう最初の行だけに出す
      const used = new Set();
      d.items.forEach((it) => {
        const k = `${osKey(it.model)}|${osKey(it.color)}|${it.size}`;
        it._os = !used.has(k) ? rows.get(k) || null : null;
        if (it._os) used.add(k);
        it._osz = OS.sizeTable[`${osKey(it.model)}|${it.size}`] || null;
      });
    }
    shownZort = z ? z.fetchedAt : null;
    groups = d.officeIndex != null ? [...d.stores, "Store Total", ...(PO ? ["Outstanding PO"] : []), ...(MY ? ["JB", "KL"] : []), "Company Total Stock"] : [...d.stores, "Total"];
    d.items.forEach((it, n) => {
      it._id = n;
      it._search = `${it.code} ${(it._codes || []).join(" ")} ${it.model} ${it.color} ${it.size}`.toLowerCase();
      recompute(it);
    });
    d._grand = sum(d.items.map((it) => it._tq));
    updateReturnInfo();
    updateOrderInfo();
    updateZortWarn();
    applyStaticTexts();
    $("source").textContent = d.title;
    $("dlOffice").hidden = !d.officeSource;
    fillSortOptions();
    $("rateToggle").hidden = !d.salesRate;
    renderFrame(d);
    render();
    renderZero();
  }

  /* ---------- 在庫0モデル シート ---------- */
  function renderZero() {
    if (!data || !data.zeroItems) return;
    const q = ($("zq").value || "").trim().toLowerCase();
    const all = data.zeroItems;
    const rows = all.filter((it) => !q || `${it.code} ${it.model} ${it.color} ${it.size}`.toLowerCase().includes(q));
    const models = [...new Set(all.map((it) => it.model))];
    const colors = new Set(all.map((it) => `${it.model}|${it.code ? it.code.split(",")[0] : it.color}`));
    // モデルごと在庫 0 のモデル (VFF の在庫一覧に 1 行もないモデル)
    const whole = models.filter((m) => !data.items.some((it) => it.model === m));
    $("zThead").innerHTML = `
      <tr class="title"><th colspan="4">${esc(t("zero.sheetTitle"))}</th></tr>
      <tr class="asof"><th colspan="4">${esc(shownZort ? t("zort.asof", { t: zortLabel() }) : "")}</th></tr>
      <tr class="h1"><th>Model</th><th>Color</th><th>Size</th><th>Code</th></tr>`;
    $("zTbody").innerHTML = rows.map((it) => `<tr><td>${esc(shortModel(it.model))}</td><td>${esc(it.color)}</td><td class="c">${esc(it.size)}</td><td>${esc(it.code || "")}</td></tr>`).join("")
      || `<tr><td class="empty" colspan="4">${esc(t("empty"))}</td></tr>`;
    $("zCount").textContent = rows.length === all.length ? t("zero.count", { m: models.length, c: colors.size, n: all.length }) : t("count.of", { n: all.length, m: rows.length });
    $("zNote").textContent = t("zero.note", { list: whole.map(shortModel).join("、") || "-" });
  }
  $("zq").addEventListener("input", renderZero);
  fetch(`stock.json?t=${Date.now()}`, { cache: "no-store" })
    .then((r) => r.json())
    .then((d) => {
      base = d;
      data = d;
      RKEY = `returns:${d.asOfDate || d.source}`;
      HL = new Set(((d.returnsSeed && d.returnsSeed.highlights) || []).map((h) => `${h.code}@${h.store}@${h.kind}`));
      const po = fetch(`outstanding_po.json?t=${Date.now()}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => { PO = j && j.items && j.items.length ? j : null; });
      const cs = fetch(`consign.json?t=${Date.now()}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => { CONSIGN = j && j.stores ? j : null; });
      const os = fetch(`office_sheet.json?t=${Date.now()}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => { OS = j && j.rows && j.rows.length ? j : null; });
      // マレーシアの在庫は 8 秒で諦める (取れなくても表は出す)
      const ac = typeof AbortController === "function" ? new AbortController() : null;
      if (ac) setTimeout(() => ac.abort(), 8000);
      const my = fetch(`api/malaysia?t=${Date.now()}`, { cache: "no-store", signal: ac ? ac.signal : undefined }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        .then((j) => { MY = j && j.items && j.items.length ? j : null; });
      return Promise.all([initReturns(), initOrders(), po, os, my, cs]);
    })
    .then(() => (window.ZORT_CACHED ? window.ZORT_CACHED : window.ZORT || null))
    .then((z) => {
      show(z);
      showView(view);
      // 前回の数で表示したときは、最新が届いたら表示し直す
      // 10 分ごとの自動更新
      // Order を入力中のときは、入力が終わってから表示し直す (打ちかけの数字を消さない)
      let pendingZ = null;
      const reshow = (z) => {
        if (z.fetchedAt === shownZort) return;
        const a = document.activeElement;
        if (a && a.matches && a.matches(".ord-in, .ret-in")) {
          if (!pendingZ) a.addEventListener("blur", () => setTimeout(() => { const p = pendingZ; pendingZ = null; if (p) reshow(p); }, 0), { once: true });
          pendingZ = z;
          return;
        }
        show(z);
      };
      if (window.ZORT) window.ZORT.then((fresh) => { if (fresh) reshow(fresh); });
      // 10 分ごとの自動更新
      window.addEventListener("zort-update", (e) => reshow(e.detail));
    })
    .catch((err) => {
      $("asof").textContent = t("loadFail");
      console.error(err);
    });
})();
