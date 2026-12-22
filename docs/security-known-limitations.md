# 安全已知限制

本文件列出 v0.14.0 安全修復後的已知限制與設計取捨，不假裝已修；後續版本已修的項目
保留編號並在標題註明版本。
每一項都有編號、原因、補償措施與後續待辦。

## E-B2 補充 — assertAdminRemains 仍有 TOCTOU 殘留（未修，v0.15 待辦）

- 現況：降權／刪除管理員時，`assertAdminRemains` 在可序列化交易內
  `count({ role: "admin" }) <= 1` 時拒絕。第五輪驗證：Serializable
  的 SSI 衝突偵測＋40001 重試（`withAuditTransaction`）可緩解——
  兩筆並行降權最後一位管理員的交易，讀寫反依賴通常會讓其中一筆
  以 40001 中止並重試，重試時讀到已降權的計數而拒絕，因此無法
  直接利用到 0 位管理員。但這是「通常會中止」的緩解，不是鎖：
  計數檢查本身沒有鎖定管理員列，理論上仍存在檢查與寫入之間的
  TOCTOU 殘留，本輪**沒有**在沒有真實 DB 並行驗證下宣稱已修好。
- 待辦（v0.15）：在 `assertAdminRemains` 交易內先鎖定全部管理員列
  （`SELECT ... FOR UPDATE`）或以 advisory lock 序列化管理員異動，
  或加 DB trigger（管理員計數不得為 0）作最後防線；並補並行測試
  （兩筆交易同時降權／刪除僅存的兩位管理員，結束後至少剩 1 位）。

## A L4 — 其餘管理員／工作人員唯讀 GET 仍只有路由層快照（未修，v0.15 一致性待辦）

- 現況：第六輪已把 `GET /api/users/[id]/sessions` 與
  `GET /api/admin/ragic/status` 改走交易內重查角色；但其餘唯讀端點
  仍只有路由層 `requireAdmin`／`requirePermission`／`requireStaff` 快照，
  降權提交恰好落在 `auth()` 與查詢之間的毫秒窗口可讀到一次回應：
  `GET /api/audit-logs`、`GET /api/error-logs`、`GET /api/courses/[id]/export`、
  `GET /api/courses/[id]/statistics`、`GET /api/sessions/[id]/qrcode`、
  `GET /api/courses/[id]/students/search`、`GET /api/courses/archived`，
  以及 SSR 後台頁面（`src/app/(admin)/layout.tsx`）本身也是同一模式。
- 影響：窗口極小且需精準掌握降權時機；回傳為唯讀資料，無寫入影響。
- 待辦（v0.15）：將上述唯讀端點與 SSR 後台佈局一併改為交易內重查角色，
  與 sessions GET／ragic status GET 一致；全面收緊超出 v0.14.0 範圍，
  本輪不改。

## M8 — OAuth token 與 session token 明文存 DB（v0.14.2 已修）

- 作法：`src/lib/auth-adapter.ts` 包裝 PrismaAdapter。
  - `Session.sessionToken` 只存 SHA-256，原文只在使用者的 HttpOnly cookie。
    取得資料庫內容的人無法拿雜湊值當 cookie 登入。
  - `Account.access_token / refresh_token / id_token` 不再寫入。本系統登入後
    不呼叫 Google API，沒有程式讀取這些值，不保存比加密後保存更安全。
  - `/api/auth/session` 只回傳使用者的 id、角色、姓名、Email、頭像與到期時間。
    先前會連同 `sessionToken` 一起回傳，頁面上的 JavaScript 讀得到。
- 為何不用原先規劃的 AES-256-GCM：雜湊沒有金鑰，不必新增
  `TOKEN_ENCRYPTION_KEY`，也沒有金鑰外洩、遺失或輪替的問題。
- 升級影響：migration `20261222000000_hash_login_tokens` 會刪除所有登入
  session 並清空既有 OAuth token，所有人需重新登入一次。刻意不把舊 session
  換算成雜湊保留：舊備份裡的明文 token 會因此繼續有效。
- 殘留風險：
  - 升級前的資料庫備份仍含舊 token。舊 session token 在升級後已失效；備份的
    存取權限與加密仍由部署方負責。
  - migration 只清理一次。切換版本期間或退回舊版後，舊程式仍會寫入明文 token，
    且舊程式會直接拿資料庫的值比對 cookie。清理與退版步驟見
    `docs/RELEASE-v0.14.2.md`。

## M2 — CSP 仍含 script-src / style-src 'unsafe-inline'（框架限制）

- 現況：Next.js 內聯腳本與樣式是 hydration 所需，移除 `unsafe-inline` 會破壞
  頁面；改用 nonce 需框架層支援，本版未做。
- 已收緊：`img-src` 移除 `https:` 萬用字元，僅允許本站、data/blob 與 Google 頭像
  （`https://lh3.googleusercontent.com`）；新增 `worker-src 'none'`、`media-src 'none'`。
- 待辦：待 Next.js 提供穩定的 CSP nonce 支援後再移除 `unsafe-inline`。

## M4 — 事件暫存檔滿載時丟棄稽核事件（設計取捨）

- 現況：事件暫存檔總量上限為 500 檔／100 MB（`src/lib/event-spool.ts`），
  超額事件直接丟棄（`enqueueSpooledEventWithStatus` 回傳 `"full"`），呼叫端
  不得改走即時寫入，否則上限形同虛設。這是磁碟的最後防線，不是節流手段。
- 取捨：持續洪水下，滿載後的新事件（錯誤事件與連線封鎖稽核）會遺失，
  管理後台看不到被丟棄的那段流量；但若不設上限，暫存檔會無限成長拖垮磁碟，
  整個服務連同已保存的事件一起受影響。
- 補償：滿載時每分鐘留一行 `event_spool_full` 檔案日誌；流量本身的節流
  仍應放在應用程式之前（例如 Cloudflare 的速率限制）。
- 待辦／建議：對 `event_spool_full` 設告警（日誌監控關鍵字告警或定期
  檢查 `logs/`），滿載即代表正在遭受洪水或節流設定不足，應盡快處理，
  而不是只等暫存檔自然消化。

## M6 — 排程腳本的主機白名單（已部分實作）

- 現況：`scripts/ragic-sync-cron.mjs` 與 `scripts/log-retention-cron.mjs`
  在呼叫內部端點前驗證網址（只允 HTTPS，本機回環才允 HTTP；拒絕帳密／
  查詢／hash；token 至少 32 字元且不得是佔位值或低熵值），並比對來源白名單：
  已設定 `NEXTAUTH_URL`／`AUTH_URL` 時，網址來源（協定＋主機＋埠號）
  必須與對外網址一致（本機回環之間視為同一主機，例如 localhost 與
  127.0.0.1，但協定與埠號仍須一致）；未設定時 fail-closed，只允許
  開發預設來源 `http://localhost:3000`（回環主機＋http＋3000 埠），
  其餘主機一律拒絕；已設定卻無效時 fail-closed 拒絕。佔位值特徵、本機判定與白名單
  邏輯集中在 `scripts/cron-config.mjs`（與 `src/lib/secrets.ts` 同步，
  有測試鎖定一致），不要在各腳本手動複製清單。
- 限制：白名單比對來源（協定＋主機＋埠號），路徑釘在預期內部端點
  （log-retention 是 `/api/internal/log-retention`，ragic worker 是
  `/api/internal/ragic/worker`）；排程服務的環境變數存取權限應與
  Web 服務分開管理。
- 待辦：排程服務改走 mTLS 或以專用網路直連內部端點時，可移除對公開網址的依賴。

## A-B1 補充 — Turnstile 單次驗證紀錄

- 現況：Turnstile 已設定時，登入必須先有伺服器端驗證紀錄。/login 表單
  與 /checkin widget 的 token 都由伺服器端向 Cloudflare 驗證，通過後
  簽發一筆短效（5 分鐘）、單次使用的紀錄，存在 Auth.js 本來就有的
  `VerificationToken` 表（只存 nonce 的 SHA-256，不存原文），並以
  HttpOnly 簽名 cookie 交給瀏覽器；Auth.js `signIn` callback 在 Google
  回呼時驗證簽名、檢查效期，並以 `deleteMany` 原子作廢該筆紀錄。
  沒有紀錄的登入（直接打 `/api/auth/signin/google`、/checkin 未經
  widget 直接 `signIn`）一律拒絕。正式環境未設定 Turnstile 時，任何
  登入仍在 `signIn` callback 與 `/api/auth/[...nextauth]` 的 GET／POST
  回呼路徑被擋下（fail-closed）。登出時（`POST /api/auth/secure-signout`
  或 Auth.js 原生登出，兩者都會觸發 `events.signOut`）會作廢未用的
  單次驗證紀錄並清除 `turnstile-verified` cookie；但在 /login 驗證後
  放棄登入、且未經任何登出流程的使用者，紀錄在 5 分鐘效期內仍可被
  同一瀏覽器的下一位使用者使用——這是驗證綁瀏覽器、未綁身分的設計窗口，
  以 5 分鐘 TTL 與單次使用補償，不是登出流程的缺口。
- 已知限制：過期未用的紀錄會留在 `verification_tokens` 表中，驗證時
  以 `expires > now` 過濾所以無效，但需靠簽發時順手清理與每日排程
  清除；多副本部署時紀錄存在 DB，可跨副本共用（不像記憶體節流）。
  `VerificationToken` 表同時是 Auth.js 的表，本專案只用 Google OAuth，
  不與 email 驗證流程共用 identifier（固定為 `turnstile-verification`）。

## H1 — 舊姓名綁定遺留（管理員清查步驟）

- 現況：v0.14.0 起點名只接受管理員預先綁定的 Google Email 或 userId，
  「唯一候選姓名即自動綁定」已移除。但 2026-06-05 之前的 migration
  （`20260605000000_allow_name_only_students`）允許只填姓名建學生，
  舊資料可能仍有未綁定 Email／userId 的學生（`googleEmail` 與 `userId`
  皆為空），這些學生無法自行點名，也不會被自動綁定。
- 清查步驟（管理員執行，不可由程式自動猜測 Email）：
  1. 在資料庫執行
     `SELECT id, name, "studentCode" FROM students WHERE "googleEmail" IS NULL AND "userId" IS NULL;`
     列出未綁定學生。
  2. 逐一向學生本人確認正確的 Google Email（以學校／課程名冊為準，
     不可只憑同名推斷），在學生編輯頁填入 `googleEmail`。填入正確
     Email 後，下次點名時系統會自動重綁：點名路由以該 Email 對上登入
     帳號後，會把該學生的 `userId` 綁定為登入帳號（見 POST /api/attendance
     的自動綁定），不需手動綁定 userId；若 Email 填錯，點名時會因
     Email 不符而拒絕，不會綁到錯誤的帳號。
  3. 若發現同一姓名曾被錯誤綁定到他人帳號，在學生編輯頁清空 Email／解綁
     （PATCH /api/students/[id]，會寫 `student_email_unbind` 稽核），
     再重新綁定正確帳號。
  4. 清查完成前，未綁定學生請假／補登仍可由管理員手動處理（不走 QR 點名）。
- 待辦：無自動 migration——Email 是身分識別，程式無法安全推斷，
  只能由管理員逐筆確認。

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
  該端點另有每來源網路每分鐘 120 次的速率限制（key 只用來源網路，不含
  sessionId：假 sessionId 再多也只耗用同一來源的額度，不會塞滿限流表
  波及合法來源）。

## H2 補充 — 舊長效 QR 設定

- v0.14.0 起 `qrCodeValiditySeconds` 上限 60 秒、`gracePeriodSeconds` 上限 120 秒。
  舊場次若存有超過上限的設定，簽發時收斂到上限，舊 token（payload 帶超大值）
  直接拒絕；管理員需將場次設定改回上限內。
- v0.14.1 起 `gracePeriodSeconds` 預設值由 60 秒改為 5 秒（上限 120 秒不變，
  管理員仍可在開場表單調整，1–120 秒）：token 實際可用時間改為有效秒數
  （預設 15 秒）＋寬限 5 秒，約 20 秒。只改預設值，既有場次已存的值不變；
  舊版以預設值送出過的課程，瀏覽器 localStorage 存著 60，載入時一併換成
  新預設 5 秒（管理員刻意改過的其他數值不受影響）。
- v0.14.1 起 QR token 認領改為每人單次使用：主鍵為 `(tokenHash, userId)`，
  不同帳號用同一串 token 各自第一次提交都成功，同一帳號重送才算重複。
  v0.14.0 的全域單次認領（`tokenHash` 主鍵）會讓大班共用 QR 每輪只放行
  1 人，是修復引入的功能回歸，已改回。
- 殘留風險（誠實記載）：共用 QR 先天無法分辨「現場同學」與「拿轉發連結、
  用自己帳號替自己簽到的不在場同學」——後者用的是自己的帳號、自己的
  Email，認領機制擋不住，只能靠短有效期（15 秒＋寬限預設 5 秒，約 20 秒）、
  同 IP 人數上限（預設 3 位）、Turnstile 來壓。真正「替別人簽到」（冒充
  他人身分）已由移除姓名綁定（只認管理員預綁的 Google Email）擋下，
  不靠單次認領；要徹底杜絕遠端代簽，需改為每人專屬 QR 連結（不在本版範圍）。

## L14 補充 — 日誌保留期

- 應用程式日誌檔保留 90 天（與 DB 錯誤事件保留期一致）；稽核檔案保留 730 天
  （2 年，與 DB 稽核紀錄保留期一致）。DB 錯誤事件 90 天、稽核 2 年，由
  `scripts/log-retention-cron.mjs` 每日清理。

## 發版注意事項 — docker-compose.local.yml 版本

- `docker/docker-compose.local.yml` 的 app image 目前已是
  `es94111/courseattendancerollcall:v0.14.3`（v0.14.3 發版時同步改版）。
  下次發版時，記得同步把此處改為新版號，否則本地 compose 會繼續跑
  舊版映像。
