// 設定ファイル (refill/refill_rules.json) をそのまま返す  —  Vercel Function
//   GET /api/rules → refill_rules.json の内容
module.exports = (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(require("../refill_rules.json"));
};
