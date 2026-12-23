# 上櫃行情代理

正式站以 `GET /api/tpex?code=6488&month=202612` 查詢櫃買中心月表。本機仍由 `scripts/serve.py` 提供相同路徑。Worker 無須 API 金鑰。

## 發布

1. 確認 `taitrend.handlebyme.com` 使用 Cloudflare 代理，Wrangler 帳號可管理該區域的 Worker 與路由。
2. 在專案根目錄執行 `node --test tests/tpexWorker.test.js`、`wrangler deploy --dry-run --config worker/wrangler.jsonc`。
3. 執行 `wrangler deploy --config worker/wrangler.jsonc`。用 [6488 月表](https://taitrend.handlebyme.com/api/tpex?code=6488&month=202612) 驗證 HTTP 200、代號及日期，確認首頁仍正常後再發布前端。

[Cloudflare 路由](https://developers.cloudflare.com/workers/configuration/routing/routes/#matching-behavior) 比對範圍包含查詢字串，故設定為 `https://taitrend.handlebyme.com/api/tpex*`。Worker 僅接受精確路徑 `/api/tpex`，其餘匹配的後綴傳回 404。

## 回復

更新後發生異常時，可在 Cloudflare 的 `taitrend-tpex` 部署歷程中還原上一版。首次部署沒有舊版時，先還原依賴此路徑的前端，再移除此 Worker 的路由。
