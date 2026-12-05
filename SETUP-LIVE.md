# 開啟即時報價（Cloudflare Worker 中繼站）

網站放在 GitHub Pages，瀏覽器不能直接連證交所或 Yahoo，所以需要一個免費的中繼站。
大約 10 分鐘，只要做一次。

## 1. 建立 Cloudflare Worker
1. 到 https://dash.cloudflare.com/sign-up 註冊（免費方案即可，不用信用卡）。
2. 左側選單 **Compute (Workers)** → **Workers & Pages** → **Create** → **Create Worker**（Start with Hello World）。
3. 名稱可填 `stock-relay`，按 **Deploy**。
4. 按 **Edit code**，把編輯器裡的程式碼全部刪掉，貼上 repo 裡 `worker/worker.js` 的全部內容，按右上角 **Deploy**。
5. 複製上方的網址，長得像 `https://stock-relay.你的帳號.workers.dev`。
6. 用瀏覽器打開 `網址/ping`，看到 `{"ok":true,...}` 就成功了。

## 2.（選用）FinMind token：台股多季財報、現金流量表、月營收
1. 到 https://finmindtrade.com/ 註冊並登入，在個人頁面複製 API token。
2. 回到 Cloudflare 的 Worker → **Settings** → **Variables and Secrets** → **Add**：
   - Type 選 **Secret**，Name 填 `FINMIND_TOKEN`，Value 貼上 token → **Deploy**。

沒有 token 也能用（次數較少；失敗時會改用 Yahoo 的財報）。

## 3. 把網址告訴網站
- 只在這台裝置用：網站「個股」分頁最下面的「即時資料中繼站」貼上網址 → 儲存並測試。
- 所有裝置都要能用：把網址填進 repo 的 `config.json`：`{"worker": "https://stock-relay.xxx.workers.dev"}`。

## 用量
- 免費方案每天 10 萬次請求。網站開著時，開盤期間每 5 秒抓一次（一個分頁一天約 3,000～5,000 次），很夠用。
- 報價來源：台股為證交所基本市況報導（約 5 秒更新），美股為 Yahoo。僅供參考，可能有延遲。
