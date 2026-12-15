# Release v0.14.1 — QR 寬限預設 5 秒、認領改每人單次、CSV 矩陣格式

- 基底：main `a6cf57d`（v0.14.0）→ 本版分支 `security-fix-v0.14.1`
- 內容：三項改動（見下）。第一輪 Code Review 5 組全部 PASS；第二輪修復（CSV 欄名去重、localStorage 遷移旗標、前端寬限上限檢查、發版文件）後再送審。
- 測試：vitest 638 passed、0 failed、31 skipped（DB 測試需真實 Postgres）；`tsc`、`biome`、`npm run build` 皆通過。

## 改動

1. **QR 寬限期預設值由 60 秒改為 5 秒**：`gracePeriodSeconds` 預設改 5 秒，上限 120 秒不變，管理員仍可在開場表單調整（1–120 秒，超過 120 秒前端先擋下，與伺服器端 zod 一致）。token 實際可用時間改為有效秒數（預設 15 秒）＋寬限 5 秒，約 20 秒。只改預設值，既有場次已存的值不變；舊版以預設值送出過的課程，瀏覽器儲存的 60 秒只遷移一次（遷移旗標記住已遷移過），管理員刻意選的 60 秒此後留存。
2. **QR token 認領改為每人單次使用**：`QrTokenUse` 主鍵由 `tokenHash` 改為 `(tokenHash, userId)`，不同帳號用同一串 token 各自第一次提交都成功，同一帳號重送才算重複。v0.14.0 的全域單次認領會讓大班共用 QR（投影在大電視上，全班掃同一組）每輪只放行 1 人、50 人要 12 分鐘以上，是修復引入的功能回歸，已改回。
3. **CSV 匯出改為矩陣格式**：直列是學生、橫列是日期（欄位標題為台北日期，同一天多場次時加開始時間區分；同一分鐘建立的場次加秒數，秒數也相同時加場次序號後綴，保證欄名唯一），格子為出席狀態與簽到時間（例如 `present 09:02`），缺席寫 `absent`，請假只寫狀態碼，無紀錄的格子亦為 `absent`；已退選但有歷史紀錄的學生仍列出。IP 位址／國家／裝置資訊欄位隨格式移除；單次上限改以格子總數計（30,000 格），超過請縮小日期範圍。

## 部署前必做

1. 先跑 migration（2 個新 migration，依序）：
   - `20261213010000_grace_period_default_5`：`attendance_sessions.gracePeriodSeconds` 預設值改 5（既有場次已存的值不變）。
   - 復原說明：此 migration 初版誤寫 Auth.js 的 `sessions` 表（無 `gracePeriodSeconds` 欄位），對正確 schema 不可能成功套用，只會留下 failed migration 紀錄（P3009）；若某 DB 已跑過舊版，需先 `prisma migrate resolve --rolled-back 20261213010000_grace_period_default_5` 再重新 deploy。
   - `20261213020000_qr_token_use_per_user_claim`：`qr_token_uses` 主鍵改為 `(tokenHash, userId)`。
   未跑 migration 即部署，新行為不生效（寬限仍為 60 秒、認領仍為全域單次），點名可能異常；請先跑 migration。
2. `docker/docker-compose.local.yml` 的 app image 已同步改為 `v0.14.1`。
3. 其餘部署條件與 v0.14.0 相同：`NEXTAUTH_SECRET` 與 `QR_SECRET` 須為不同真實隨機值、本地 compose 需 `POSTGRES_PASSWORD`、正式環境未設 Turnstile 時登入會被拒絕。

## 殘留轉發風險（誠實說明）

- 共用 QR 先天無法分辨「現場同學」與「拿轉發連結、用自己帳號替自己簽到的不在場同學」：該層風險靠短有效期（15 秒＋寬限預設 5 秒，約 20 秒）、同 IP 人數上限（預設 3 位）與 Turnstile 來壓，無法完全擋下事先約好、等著轉發的情況。
- 真正「替別人簽到」（冒充他人身分）已由 v0.14.0 移除姓名綁定擋下（只認管理員預綁的 Google Email），不靠單次認領。
- 詳見 `docs/security-known-limitations.md` H2 補充。

## 已知限制（未修，列入 v0.15，與 v0.14.0 相同）

- OAuth／session token 明文存 DB（M8，需自訂 Auth.js adapter 加密）。
- CSP 仍含 Next.js 所需的 `unsafe-inline`（M2，框架限制）。
- 單機記憶體限流在多副本下會放大（M9）。
- `assertAdminRemains` 管理員計數 TOCTOU 殘留：Serializable＋40001 重試可緩解，無法直接利用到 0 位管理員，但計數檢查本身未鎖列，v0.15 加鎖或 DB trigger。
- 其餘管理員／工作人員唯讀 GET 仍只有路由層快照（A L4，v0.15 一致性待辦）。
- 詳見 `docs/security-known-limitations.md`。
