# 安全已知限制（v0.14.0）

本文件列出 v0.14.0 安全修復後仍存在的已知限制與設計取捨，不假裝已修。
每一項都有編號、原因、補償措施與後續待辦。

## M8 — OAuth token 與 session token 明文存 DB（未修，v0.15 待辦）

- 現況：`Account.access_token / refresh_token / id_token` 與 `Session.sessionToken`
  以明文存於 PostgreSQL。Auth.js PrismaAdapter 直接讀寫這些欄位，欄位級加密
  （AES-256-GCM）需自訂 adapter 包裝加解密，改動牽涉登入、session 驗證與
  token 刷新流程，v0.14.0 未做。
- 補償措施（已做）：
  - 檔案日誌脫敏（`src/lib/logger.ts`）：token / secret / password 類欄位一律
    `[redacted]`，Email 與 IP 遮蔽，不經日誌輸出 token。
  - 沒有任何 API 回傳 Account / Session token。
  - DB 備份與日誌不得含 token；備份檔案的存取權限與加密由部署方負責。
- 待辦（v0.15）：自訂 PrismaAdapter 包裝，在 `linkAccount` / `updateAccount` 寫入時
  以 `TOKEN_ENCRYPTION_KEY`（環境變數提供，缺失時拒絕啟動）加密，讀取時解密；
  並以 migration 輪替既有明文 token。

## M2 — CSP 仍含 script-src / style-src 'unsafe-inline'（框架限制）

- 現況：Next.js 內聯腳本與樣式是 hydration 所需，移除 `unsafe-inline` 會破壞
  頁面；改用 nonce 需框架層支援，本版未做。
- 已收緊：`img-src` 移除 `https:` 萬用字元，僅允許本站、data/blob 與 Google 頭像
  （`https://lh3.googleusercontent.com`）；新增 `worker-src 'none'`、`media-src 'none'`。
- 待辦：待 Next.js 提供穩定的 CSP nonce 支援後再移除 `unsafe-inline`。

## M9 — 單機記憶體限流在多副本下的限制

- 現況：所有速率限制（點名、API、checkin、錯誤事件節流）計數都在單一 Node
  程序記憶體中，多副本部署時各副本獨立計算，上限隨副本數放大。
- 補償：反向代理／WAF 層級的流量控管仍是主要防線；應用層限流是縱深防禦。
- 待辦：如需跨副本一致的限流，改用 Redis 等共享儲存。

## L9 — 未登入可查場次課程名稱／狀態（設計取捨）

- 現況：`GET /api/checkin/sessions/[id]` 未登入即可呼叫，回傳 `courseName`、
  `sessionStatus`、`officialStartTime`。
- 原因：點名頁在登入前就必須顯示課程名稱、場次狀態與官方開始時間（遲到判斷
  基準），收緊會讓未登入的點名頁無法渲染。
- 補償：除此三者外不回傳其他欄位；自己的出席紀錄只在已登入且身分對應時回傳；
  該端點另有每來源每場次每分鐘 120 次的速率限制。

## H2 補充 — 舊長效 QR 設定

- v0.14.0 起 `qrCodeValiditySeconds` 上限 60 秒、`gracePeriodSeconds` 上限 120 秒。
  舊場次若存有超過上限的設定，簽發時收斂到上限，舊 token（payload 帶超大值）
  直接拒絕；管理員需將場次設定改回上限內。

## L14 補充 — 日誌保留期

- 應用程式日誌檔保留 90 天（與 DB 錯誤事件保留期一致）；稽核檔案保留 730 天
  （2 年，與 DB 稽核紀錄保留期一致）。DB 錯誤事件 90 天、稽核 2 年，由
  `scripts/log-retention-cron.mjs` 每日清理。
