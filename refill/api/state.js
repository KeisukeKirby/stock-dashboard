// 画面で直した内容・承認・入荷予定の上書き・例外の週を全員で共有する API  —  Vercel Function (Upstash Redis)
//   GET  /api/state                      → { configured, edits: { 店|補充日: {...} }, approvals: [...], arrivals: { PO: 日付 }, force: { 店|補充日: "send"|"skip" } }
//   POST /api/state { type: "edit", store, refillDate, sku, qty, auto, reason, by }   Refill QTY の手直し (理由つき。ルールの見直しに使う)
//   POST /api/state { type: "force", store, refillDate, value: "send"|"skip"|null }    例外の週 (この週は出す・出さない)
//   POST /api/state { type: "arrival", po, date }                                     入荷予定の上書き (date を空にすると元に戻す)
//   POST /api/state { type: "approve", store, refillDate, by, lines: [...], totals }   承認 (日時と Refill QTY の最終版を保存)
//   POST /api/state { type: "approval-update", id, patch }                            承認の記録に伝票番号・通知の結果を足す
// 保存先がないとき (ローカルなど) は configured: false を返し、画面はこのブラウザにだけ保存する。パスワードは使わない。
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
  const r = await fetch(`${KV_URL.replace(/\/$/, "")}/pipeline`, { method: "POST", headers: { Authorization: `Bearer ${KV_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(commands) });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  const out = await r.json();
  const err = out.find((x) => x && x.error);
  if (err) throw new Error(err.error);
  return out.map((x) => x.result);
}
const K = { edits: "refill:v1:edits", log: "refill:v1:editlog", approvals: "refill:v1:approvals", arrivals: "refill:v1:arrivals", force: "refill:v1:force" };
const hash = (flat) => { const o = {}; for (let i = 0; i < (flat || []).length; i += 2) { try { o[flat[i]] = JSON.parse(flat[i + 1]); } catch (_) { o[flat[i]] = flat[i + 1]; } } return o; };
const clean = (s, n) => String(s == null ? "" : s).slice(0, n || 200);

async function body(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  let s = "";
  for await (const c of req) s += c;
  return JSON.parse(s || "{}");
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!KV_URL || !KV_TOKEN) return res.status(200).json({ configured: false, edits: {}, approvals: [], arrivals: {}, force: {} });
  try {
    if (req.method === "POST") {
      const b = await body(req), now = new Date().toISOString();
      const run = `${clean(b.store, 10)}|${clean(b.refillDate, 10)}`;
      if (b.type === "edit") {
        const [raw] = await kv([["HGET", K.edits, run]]);
        const cur = raw ? JSON.parse(raw) : {};
        if (b.qty == null || b.qty === "") delete cur[b.sku]; else cur[clean(b.sku, 60)] = { qty: Math.max(0, Math.round(Number(b.qty) || 0)), auto: Number(b.auto) || 0, reason: clean(b.reason, 300), by: clean(b.by, 40), at: now };
        await kv([["HSET", K.edits, run, JSON.stringify(cur)], ["LPUSH", K.log, JSON.stringify({ run, sku: clean(b.sku, 60), qty: b.qty, auto: b.auto, reason: clean(b.reason, 300), by: clean(b.by, 40), at: now })], ["LTRIM", K.log, 0, 1999]]);
      } else if (b.type === "force") {
        await kv([b.value ? ["HSET", K.force, run, JSON.stringify(clean(b.value, 4))] : ["HDEL", K.force, run]]);
      } else if (b.type === "arrival") {
        await kv([b.date ? ["HSET", K.arrivals, clean(b.po, 40), JSON.stringify(clean(b.date, 10))] : ["HDEL", K.arrivals, clean(b.po, 40)]]);
      } else if (b.type === "approve") {
        const rec = { id: `${run}|${now}`, store: clean(b.store, 10), storeName: clean(b.storeName, 40), refillDate: clean(b.refillDate, 10), by: clean(b.by, 40), at: now, totals: b.totals || {}, lines: (b.lines || []).slice(0, 2000), dn: [], notify: null };
        await kv([["LPUSH", K.approvals, JSON.stringify(rec)], ["LTRIM", K.approvals, 0, 199]]);
        return res.status(200).json({ ok: true, approval: rec });
      } else if (b.type === "approval-update") {
        const list = await kv([["LRANGE", K.approvals, 0, 199]]);
        const i = (list[0] || []).findIndex((x) => { try { return JSON.parse(x).id === b.id; } catch (_) { return false; } });
        if (i < 0) return res.status(404).json({ error: "approval not found" });
        const rec = { ...JSON.parse(list[0][i]), ...(b.patch || {}) };
        await kv([["LSET", K.approvals, i, JSON.stringify(rec)]]);
        return res.status(200).json({ ok: true, approval: rec });
      } else return res.status(400).json({ error: "unknown type" });
      return res.status(200).json({ ok: true });
    }
    const [edits, approvals, arrivals, force, log] = await kv([["HGETALL", K.edits], ["LRANGE", K.approvals, 0, 49], ["HGETALL", K.arrivals], ["HGETALL", K.force], ["LRANGE", K.log, 0, 199]]);
    const parse = (l) => (l || []).map((x) => { try { return JSON.parse(x); } catch (_) { return null; } }).filter(Boolean);
    res.status(200).json({ configured: true, edits: hash(edits), approvals: parse(approvals), arrivals: hash(arrivals), force: hash(force), log: parse(log) });
  } catch (e) {
    res.status(502).json({ configured: true, error: String(e.message || e).slice(0, 200) });
  }
};
