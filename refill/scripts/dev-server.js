// ローカル確認用のサーバー: node scripts/dev-server.js [port]
//   public/ を配信し、/api/zort と /api/zort-sales は本番 (REFILL_UPSTREAM。既定は在庫ダッシュボード) へ読み取りだけ中継する。
//   そのほかの /api/* はこのフォルダの関数をそのまま動かす (Zort のキーがないので /api/dn は 503 になり、伝票は作られない)。
//   保存先 (Upstash) の環境変数がないので、手直し・承認はブラウザにだけ保存される。本番のデータには書き込まない。
const http = require("http");
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..");
const UP = (process.env.REFILL_UPSTREAM || require("../refill_rules.json").sources.stockDashboard).replace(/\/$/, "");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/orders") { // 本番では api/orders.js が Zort から直接読む。ここでは在庫ダッシュボードの一覧を借りる
      const ym = url.searchParams.get("ym") || "", [y, m] = ym.split("-").map(Number), last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const r = await fetch(`${UP}/api/zort-sales?orders=1&from=${ym}-01&to=${ym}-${String(last).padStart(2, "0")}&ch=.*`);
      res.writeHead(r.status, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (/^\/api\/(zort|zort-sales)$/.test(url.pathname)) {
      const r = await fetch(UP + url.pathname + url.search);
      res.writeHead(r.status, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (url.pathname.startsWith("/api/")) {
      const file = path.join(ROOT, "api", path.basename(url.pathname) + ".js");
      if (!fs.existsSync(file)) { res.writeHead(404); return res.end("{}"); }
      res.status = (c) => { res.statusCode = c; return res; };
      res.json = (o) => { res.setHeader("Content-Type", "application/json; charset=utf-8"); res.end(JSON.stringify(o)); };
      return await require(file)(req, res);
    }
    let p = url.pathname === "/" ? "/index.html" : url.pathname;
    let file = path.join(ROOT, "public", p);
    if (!fs.existsSync(file) && fs.existsSync(file + ".html")) file += ".html";
    if (!file.startsWith(path.join(ROOT, "public")) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.statusCode = 500; res.end(JSON.stringify({ error: String(e.message || e) }));
  }
}).listen(+process.argv[2] || 5177, () => console.log(`refill dev server: http://localhost:${+process.argv[2] || 5177}  (Zort data from ${UP}, read-only)`));
