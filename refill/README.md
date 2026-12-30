# 補充提案ページ (refill-planner)

店を選んでボタンを押すと、補充するか・何を何個・なぜ、を出すページ。仕様は「補充提案ページ 仕様書 v0.5」。
在庫ダッシュボード (リポジトリ直下) とは別の Vercel プロジェクトで、このフォルダ (`refill/`) が Root Directory。

## 流れ

店を選ぶ → 「補充内容を作る」 → 表を確かめる・Refill QTY を直す (理由を保存) → Excel → 承認 (ボタン 1 つ) → Zort に移動伝票 (Pending) → LINE で通知

## 中身

| 場所 | 役割 |
|---|---|
| `refill_rules.json` | ルールの数字とリストのすべて (コードには書かない)。画面の「ルール」タブに日本語で出る |
| `public/engine.js` | 計算 (ブラウザとテストの両方で使う) |
| `public/data.js` | データの読み込み (`/api/*` から) |
| `public/app.js` `i18n.js` `style.css` `index.html` | 画面 (日本語・英語・タイ語。補充の表と指示書は英語) |
| `api/zort.js` `api/zort-sales.js` | 在庫ダッシュボードの関数のコピー (在庫・移動伝票の読み取り) |
| `api/orders.js` | 受注を 1 か月分ずつ返す。終わった月は CDN に置く (60 秒以内に結果を出すため) |
| `api/source.js` | 在庫ダッシュボードの在庫表 (Siam Discovery・Central CL)・未入荷・百貨店の販売 |
| `api/state.js` | 手直し・承認・入荷予定の上書き・「この回だけ」の保存 (Upstash) |
| `api/dn.js` | 承認された内容から Zort の移動伝票を作る (`REFILL_DN_ENABLED=1` のときだけ。それ以外は試運転) |
| `api/notify.js` | LINE のグループへ通知 |
| `scripts/test.js` | 仕様書 8 章のテスト。結果は `scripts/test-results/` |

## 環境変数 (Vercel の画面で入れる。コードやチャットには書かない)

- Zort のキー: 在庫ダッシュボードと同じもの (`ZORT_ACCOUNTS` と、アカウントごとの `ZORT_<名前>_STORENAME` / `_APIKEY` / `_APISECRET`)
- 保存先: Upstash Redis (`KV_REST_API_URL` / `KV_REST_API_TOKEN`)。ないときは手直し・承認がそのブラウザにだけ残る
- `REFILL_DN_ENABLED=1`: 入れると承認のときに本当に移動伝票を作る。入れるまでは作る内容の確認だけ
- LINE: `LINE_CHANNEL_ACCESS_TOKEN` / `LINE_GROUP_ID`。ないときは通知しない

## 手元で動かす

```
node scripts/dev-server.js          # http://localhost:5177  (Zort のデータは在庫ダッシュボードの API から読み取りだけ)
node scripts/test.js --fresh        # 8 章のテスト (--tune でランクの単位の比較、--base <URL> で本番の API を使う)
python scripts/build_fixtures.py    # 確定済みの補充計画 (Excel) → scripts/fixtures/*.json
```

## Vercel の設定

Root Directory `refill` / 本番ブランチ `claude/refill-planner` / プレビューデプロイ無効 /
Ignored Build Step `git diff --quiet ${VERCEL_GIT_PREVIOUS_SHA:-HEAD^} HEAD -- .`
