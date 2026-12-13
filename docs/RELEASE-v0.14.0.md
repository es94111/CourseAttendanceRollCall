# Release v0.14.0 — 安全修復

- 基底：main `8d1d5e3`（v0.13.6）→ 本版分支 `security-fix-v0.14.0`
- 審查：28 條真正漏洞（Critical 0、High 3、Medium 10、Low 15），經 7 輪 Code Review（5 組平行：A 身分驗證、B 注入／SSRF、C 前端、D 基礎設施、E 資源授權）與 6 輪修復後，第七輪 5 組全部 PASS。
- 測試：vitest 623 passed、0 failed、31 skipped（DB 測試需真實 Postgres）；`tsc`、`biome`、`npm run build` 皆通過。

## High 修復（3 條）

1. 移除姓名比對自動綁定：點名只接受管理員預先綁定的 Google Email 或 userId；未綁定的學生請管理員預填 Email。
2. QR token 改為單次使用：首次驗證的帳號認領該 token，其他帳號再用同一連結會被拒絕；同 IP 分享限制預設啟用（3 位）；QR 有效秒數上限 60 秒、寬限上限 120 秒。
3. 佔位密鑰不再可用：`.env.example` 佔位值改為明顯不可用格式；`NEXTAUTH_SECRET`／`QR_SECRET` 啟動時驗證存在、長度與非佔位值，否則拒絕啟動。

## 其他重點修復

- Session 有效期 7 天（每 1 天刷新），管理員可撤銷某帳號的全部 session；撤銷 API 交易內鎖操作者列再重查角色，降權競態無法繞過。
- Cookie 驗證請求要求 Origin 或 Sec-Fetch-Site 至少其一且可信；正式環境未設 `NEXTAUTH_URL` 時拒絕以 Host 推導 QR 連結與 Origin。
- Turnstile 單次驗證：登入必須先有伺服器端驗證紀錄（5 分鐘、單次使用、只存 nonce SHA-256）；正式環境未設定時登入一律拒絕（fail-closed）；登出時作廢未用紀錄。
- 資料庫 TLS 強制：遠端 DB 強制 `sslmode=require`（保留 `verify-ca`／`verify-full`）；重複 `host`／`hostaddr`／`sslmode` 參數即拒絕連線；鍵值格式空值不再覆寫非空值；Docker 內部主機（`db`、RFC 1918）豁免。
- 事件暫存檔上限 500 檔／100 MB，超額丟棄不再改走即時寫入；Ragic worker token 未達 32 字元時端點回 503；排程腳本驗證 worker 網址與主機白名單（未設 `NEXTAUTH_URL` 時只允 `http://localhost:3000`，路徑釘在預期內部端點）。
- 速率限制：點名、API、check-in 查詢皆有限流；限流 key 只用來源網路，假 sessionId 洪水不再波及合法來源。
- 日誌脫敏：遮蔽 Email、IP、token／secret／password 類欄位；稽核檔保留期統一 2 年。
- 點名交易內重查選課（`FOR SHARE` 鎖選課列，退選無法在重查與寫入之間插隊），認領 QR token 移到全部檢查之後並與點名紀錄寫入同一交易。
- 場次 close／reopen／void、補登、請假皆在交易內鎖場次列後重查狀態，已作廢場次無法復活。

## 部署前必做

1. 先跑 migration（新增 `qr_token_uses` 表、`session_revoke` 稽核 enum、Turnstile 驗證紀錄），否則點名會 500。
2. `NEXTAUTH_SECRET` 與 `QR_SECRET` 必須是不同且真實的隨機值，舊佔位值啟動時會被拒絕。
3. 本地 docker-compose 現需 `POSTGRES_PASSWORD`（建議 `openssl rand -hex 24`，base64 含 `/` 會破壞 `DATABASE_URL` 解析）。
4. 正式環境未設定 Turnstile 時登入將被拒絕，請先設定金鑰。
5. 舊場次若 QR 有效秒數超過 60 秒或寬限超過 120 秒，舊 token 會失效，請管理員調整設定。
6. 舊姓名綁定遺留：未綁定 Email／userId 的學生無法自行點名，管理員清查步驟見 `docs/security-known-limitations.md` H1。

## 已知限制（未修，列入 v0.15）

- OAuth／session token 明文存 DB（M8，需自訂 Auth.js adapter 加密）。
- CSP 仍含 Next.js 所需的 `unsafe-inline`（M2，框架限制）。
- 單機記憶體限流在多副本下會放大（M9）。
- `assertAdminRemains` 管理員計數 TOCTOU 殘留：Serializable＋40001 重試可緩解，無法直接利用到 0 位管理員，但計數檢查本身未鎖列，v0.15 加鎖或 DB trigger。
- 其餘管理員／工作人員唯讀 GET 仍只有路由層快照（A L4，v0.15 一致性待辦）。
- 詳見 `docs/security-known-limitations.md`。
