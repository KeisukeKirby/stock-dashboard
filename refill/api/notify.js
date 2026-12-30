// 決まった補充内容を社内の LINE グループに知らせる API  —  Vercel Function
//   GET  /api/notify → { configured }
//   POST /api/notify { store, refillDate, total, lines, dn: [伝票番号], url } → { ok }
// 環境変数: LINE_CHANNEL_ACCESS_TOKEN (通知用の公式アカウントの Messaging API)、LINE_GROUP_ID (社内グループ)。
// 未設定のときは configured: false を返し、何も送らない。
async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  let s = "";
  for await (const c of req) s += c;
  return JSON.parse(s || "{}");
}
module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN, to = process.env.LINE_GROUP_ID;
  if (!token || !to) return res.status(200).json({ configured: false });
  if (req.method !== "POST") return res.status(200).json({ configured: true });
  try {
    const b = await readBody(req);
    const text = [
      `Refill confirmed: ${String(b.storeName || b.store).slice(0, 40)}`,
      `Refill date: ${String(b.refillDate).slice(0, 10)}`,
      `Total: ${Number(b.total) || 0} pcs (${Number(b.lines) || 0} lines)`,
      `Delivery Note: ${(b.dn || []).map((x) => String(x).slice(0, 30)).join(", ") || "-"}`,
      b.url ? `Excel: ${String(b.url).slice(0, 300)}` : "",
    ].filter(Boolean).join("\n");
    const r = await fetch("https://api.line.me/v2/bot/message/push", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ to, messages: [{ type: "text", text }] }) });
    if (!r.ok) return res.status(502).json({ configured: true, ok: false, error: `LINE ${r.status}` });
    res.status(200).json({ configured: true, ok: true });
  } catch (e) {
    res.status(502).json({ configured: true, ok: false, error: String(e.message || e).slice(0, 200) });
  }
};
