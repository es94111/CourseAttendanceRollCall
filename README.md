# 課程點名系統（Course Attendance Roll Call）

以 Next.js（App Router）打造的全端課程點名系統。管理員可建立課程、匯入學生名單、開啟動態 QR Code 點名 Session；學生使用 Google 帳號掃描 QR Code 完成點名。系統自動統計出席率，並支援含 PII 警告的 CSV 匯出與雙軌稽核日誌。

> **目前版本**：0.13.6（開發中）
> **版本歷程**：[changelog.json](./changelog.json)
> **功能規格**：[specs/001-course-attendance-rollcall/spec.md](./specs/001-course-attendance-rollcall/spec.md)
> **實作計畫**：[specs/001-course-attendance-rollcall/plan.md](./specs/001-course-attendance-rollcall/plan.md)
> **專案憲法**：[.specify/memory/constitution.md](./.specify/memory/constitution.md)

## 核心功能

- **課程與名單管理**：管理員可新增／編輯／封存課程，並透過 CSV 批次匯入或手動逐筆新增學生資料。
- **動態 QR Code 點名**：每 15 秒輪換的 HMAC 簽名 QR Code，學生掃描後以 Google OAuth 完成點名。
- **角色制存取控制**：管理員與學生共用同一登入入口，依 `role` 欄位自動導向不同頁面。
- **遲到與請假管理**：可為每門課程設定遲到判定門檻，並手動新增請假記錄。
- **出席統計與 CSV 匯出**：自動計算出席率，含 PII 警告與稽核日誌的 CSV 匯出（矩陣格式：直列學生、橫列日期，格子為出席狀態與簽到時間；單次上限 30,000 格）。
- **稽核日誌**：所有敏感操作同時寫入資料庫與結構化 JSON 檔案，並提供後台查詢頁。
- **錯誤紀錄**：學生點名與登入過程中發生的錯誤皆以穩定代碼記錄原因、嚴重程度與相關情境（課程、場次、學生、連線位置），管理後台提供專屬查詢頁；學生畫面上的錯誤訊息旁也會顯示同一組代碼，方便回報問題。
- **介面偏好**：支援淺色、深色與跟隨系統三種主題，以及繁體中文／英文介面切換；首次使用依瀏覽器語言決定，選擇以 Cookie（`ui-theme`、`ui-locale`）保存在瀏覽器，登入前後與登出後皆有效。匯出檔、Ragic 欄位與已儲存的紀錄內容維持中文原樣。

## 技術堆疊

| 類別 | 選用 |
|------|------|
| 全端框架 | Next.js（App Router）+ TypeScript |
| 身份驗證 | NextAuth.js（Google OAuth） |
| 資料庫 | PostgreSQL + Prisma ORM |
| 即時推送 | Server-Sent Events（SSE） |
| UI | Tailwind CSS + shadcn/ui |
| 測試 | Vitest + Testing Library + supertest |
| 程式碼檢查與排版 | Biome |
| 日誌 | Winston（每日輪轉的結構化 JSON 檔案） |
| 部署 | Docker（本地 docker-compose；正式環境 Zeabur 或雲端 VPS） |

## 快速開始

### 必要環境

- Node.js 26 LTS（CI 與 Docker 使用同一個主版本）
- PostgreSQL（建議透過 Docker 啟動）
- Google Cloud Console 取得的 OAuth 2.0 Client ID／Secret

### 初次設定

```bash
# 1. 安裝套件
npm install

# 2. 複製環境變數範本並填入實際值
cp .env.example .env

# 3. 套用資料庫遷移
npm run prisma:migrate

# 4. 啟動開發伺服器
npm run dev
```

開啟瀏覽器 [http://localhost:3000](http://localhost:3000) 即可進入登入頁。

### 環境變數

| 變數 | 必填 | 用途 | 範例／說明 |
|------|:----:|------|------------|
| `DATABASE_URL` | ✅ | PostgreSQL 連線字串 | `postgresql://user:pass@host:5432/rollcall?schema=public` |
| `NEXTAUTH_URL` | ✅ | 應用程式對外網址，Auth.js 用來組裝 OAuth callback URL | 開發 `http://localhost:3000`；正式 `https://attendance.example.edu` |
| `NEXTAUTH_SECRET` | ✅ | NextAuth Session／JWT 簽章密鑰，**至少 32 字元** | 產生方式：`openssl rand -base64 48` |
| `GOOGLE_CLIENT_ID` | ✅ | Google OAuth 2.0 Client ID | 從 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 取得 |
| `GOOGLE_CLIENT_SECRET` | ✅ | Google OAuth 2.0 Client Secret | 同上 |
| `QR_SECRET` | ✅ | QR Code HMAC 簽章密鑰，**至少 32 字元**，獨立於 `NEXTAUTH_SECRET` | 產生方式：`openssl rand -base64 48` |
| `ADMIN_EMAILS` | ✅ | 首次登入即指派為管理員的 Email 白名單，逗號分隔 | `admin@school.edu,dept@school.edu` |
| `TZ` | 建議 | 應用程式時區，固定為 `Asia/Taipei` | 預設由 Dockerfile 設好 |
| `AUTH_TRUST_HOST` | 選填 | 反向代理後若需顯式信任 host，可設 `true`；本專案已在 `src/lib/auth.ts` 設 `trustHost: true`，通常不需另外設定 | `true` |
| `TRUSTED_PROXY_MODE` | 正式環境必須確認 | 決定從哪個標頭取得用戶端 IP（影響連線限制規則、同 IP 代簽上限與稽核紀錄）。設錯會讓用戶端可自行偽造 IP，見下方「[來源 IP 與反向代理](#來源-ip-與反向代理)」 | `cloudflare`（預設）／`forwarded`／`none` |
| `RAGIC_ENABLED` | 選填 | 啟用 PostgreSQL → Ragic 單向同步 | `false` |
| `RAGIC_BASE_URL`、`RAGIC_API_KEY`、`RAGIC_ACCOUNT`、`RAGIC_TAB_FOLDER`、`RAGIC_SHEET_INDEX` | 啟用 Ragic 時必填 | Ragic 官方線上 API 設定；API Key 僅放伺服器環境變數 | 依 Ragic 帳號與表單設定 |
| `RAGIC_FIELD_*` | 啟用 Ragic 時必填 | Ragic 出缺席表單的 Field ID | 依 Ragic 表單欄位設定 |
| `RAGIC_WORKER_TOKEN` | 啟用 Ragic 時必填 | Web service 驗證 Railway Worker 的 Bearer Token；不可與 Ragic API Key 共用 | 使用隨機長字串 |
| `RAGIC_WORKER_BATCH_SIZE` | 選填 | 每次同步批次最多處理的工作數，範圍 `1–100`；同時決定 Railway Worker 排程與管理後台「立即同步」按鈕一次的處理量 | `25` |
| `RAGIC_API_VERSION` | 選填 | Ragic Web service API 版本；未設定時使用 `2025-01-01` | 官方建議的日期版本 |
| `RAGIC_TIMEOUT_MS` | 選填 | 單次 Ragic API 呼叫的 timeout（毫秒）；Worker 端排程另設 10 分鐘上限 | `8000` |

完整範本見 [.env.example](./.env.example)。

啟用前請在 [Ragic 官方 Cloud](https://www.ragic.com/intl/zh-TW/home) 建立專用 Service Account，
再填入該帳號產生的 API Key。 `RAGIC_BASE_URL`、Account、Tab Folder、Sheet Index 與所有 Field ID 必須填入實際帳號／表單取得的值，程式不提供猜測值。

> ⚠️ **安全提醒**：`NEXTAUTH_SECRET`、`QR_SECRET`、`GOOGLE_CLIENT_SECRET` 切勿提交至 Git，部署時透過 CI Secrets 或部署平台環境變數注入。

## 常用指令

```bash
npm run dev               # 啟動開發伺服器
npm run build             # 正式環境建置
npm run start             # 啟動正式版本
npm run lint              # 執行 Biome 檢查
npm run format            # 自動排版程式碼
npm run check             # 檢查 + 排版檢查（CI 使用）
npm run test              # 執行 Vitest 全部測試
npm run test:watch        # 監看模式
npm run prisma:generate   # 重新產生 Prisma Client
npm run prisma:migrate    # 套用資料庫遷移（開發環境）
```

## 專案結構

```
src/
├── app/
│   ├── (admin)/        # 管理員路由群組（dashboard、courses、sessions、statistics、users、audit-logs、error-logs）
│   ├── (student)/      # 學生路由群組（my-attendance）
│   ├── api/            # API Routes（courses、sessions、attendance、students、users、leave、audit-logs、error-logs）
│   ├── checkin/        # 學生掃描 QR Code 後的點名頁
│   ├── login/          # 共用登入頁
│   └── layout.tsx
├── components/         # 管理員／學生／共用 UI 元件
├── lib/                # auth、prisma、qrcode、hmac、csv、logger、audit、error-codes、error-events、attendance-stats、i18n（語系與主題偏好）等核心邏輯
└── types/
prisma/
├── schema.prisma
└── migrations/
tests/                  # unit / integration / contract
docker/                 # Dockerfile 與 docker-compose
specs/                  # Spec-Driven Development 文件
.specify/               # 憲法、模板、擴充腳本
```

## 開發流程

本專案採用 [Spec-Driven Development](.specify/memory/constitution.md)，新功能依序執行：

```
/speckit-specify → /speckit-clarify（視需要） → /speckit-plan → /speckit-tasks → /speckit-implement
```

所有規格、計畫、任務文件 MUST 以繁體中文撰寫；程式碼識別字使用英文。詳細規範見 [.specify/memory/constitution.md](./.specify/memory/constitution.md)。

## Docker 部署

`docker/` 目錄提供多階段 `Dockerfile` 與本地用的 `docker-compose.yml`，可直接打包部署。

### 架構說明

- **多階段建置**：`deps` 使用根目錄鎖檔，`builder` 產生 Prisma Client 和 Next.js standalone。獨立的 Prisma CLI 使用 `docker/prisma-cli/package-lock.json`，更新 Prisma 時需同步兩份鎖檔。
- **最小執行環境**：各目標以 `scratch` 組裝 Node、所需函式庫及套件中繼資料，並以 UID `100`、GID `101` 執行。
- **三個建置目標**：`runner` 是預設目標，啟動時先遷移再提供服務。正式部署可先執行一次 `migrator`，再啟動免附完整 Prisma CLI 的 `web`。
- **停機與日誌**：SIGTERM 會結束點名及統計的 SSE，讓 Next.js 收尾。Compose 與 Railway 設有 30 秒的停止時間。掛載 `/app/logs` 時，讓 UID `100`、GID `101` 可寫入該目錄。

### 方法一：本地 docker-compose（開發／測試）

`docker/docker-compose.yml` 已含 PostgreSQL 與應用程式服務，最快上手方式：

```bash
# 1. 在專案根目錄建立 .env，填入下列密鑰（缺一不可，否則 compose 或 app 拒絕啟動）
#    POSTGRES_PASSWORD、NEXTAUTH_SECRET、GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET、
#    QR_SECRET、ADMIN_EMAILS
#    資料庫密碼用 openssl rand -hex 24 產生（只含 0-9a-f；不要用 base64，
#    內插進 DATABASE_URL 會解析錯誤），產生後同步填進 DATABASE_URL 的密碼段。
#    其他密鑰用 openssl rand -base64 48 產生。
cp .env.example .env  # 編輯後填入實際值

# 2. 啟動
docker compose -f docker/docker-compose.yml up --build

# 3. 開啟 http://localhost:3000
```

compose 內建：
- PostgreSQL 18（資料持久化於 named volume `postgres_data`）
- `depends_on` healthcheck，DB ready 後才啟動 app
- App 啟動時自動跑 migrations，**首次啟動即可直接登入使用**

### 方法二：部署到 Railway

本專案已提供根目錄的 [`railway.json`](./railway.json)，會明確指定使用 `docker/Dockerfile`，避免 Railway 因 Dockerfile 不在根目錄而改用 Railpack。部署完成後，請在 Railway 服務設定執行以下操作：

1. `Settings → Deploy → Serverless` 開啟 Serverless（舊介面可能顯示為 App Sleeping）。
2. 開啟後重新部署一次；Railway 的 Serverless 設定要在新建立的 container 上才會生效。
3. 確認服務沒有開啟中的點名頁、投影頁或外部 uptime monitor；這些連線與請求會讓服務保持活躍。

Railway 會以服務的 outbound traffic 判斷閒置。應用程式已關閉 Next.js telemetry、讓 PostgreSQL pool 在 5 秒閒置後釋放連線，並在沒有 active Session 時不建立 SSE 輪詢；停止流量後通常需等待約 5～10 分鐘才會顯示 Sleeping。啟用 Serverless 本身不能由應用程式程式碼代替，且每次啟用後都需要重新部署。

若 Railway 服務尚未使用 `railway.json`，也可在 Variables 新增 `RAILWAY_DOCKERFILE_PATH=docker/Dockerfile`，再重新部署。部署記錄應可看到使用 Dockerfile 建置，而非只使用 Railpack 的 `npm start`。

若要讓 Railway 使用 CI 掃過的同一份映像，在 Service Source 選擇 Docker Image，填入 Docker CI 摘要中的映像 digest。改用映像來源時，在服務變數設定 `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30` 並保留 `/api/health` 探測。

#### Ragic 持久化同步 Worker

Ragic 是線上雲端服務；Web service 不應在學生點名 request 內等待 Ragic API。啟用 Ragic 後，請在 Railway 建立第二個使用相同 repository／Dockerfile 的 service，作為短暫執行後結束的同步 Worker：

1. 在主要 Web service 設定 `RAGIC_ENABLED=true`、`RAGIC_WORKER_TOKEN` 與 `RAGIC_WORKER_BATCH_SIZE=25`。
2. 建立第二個 Railway service，使用同一個 `docker/Dockerfile`，但將 Start Command 設為 `node scripts/ragic-sync-cron.mjs`。
3. Worker service 設定：

   ```env
   RAGIC_WORKER_URL=https://<Web-service-domain>/api/internal/ragic/worker
   RAGIC_WORKER_TOKEN=<與 Web service 完全相同的隨機 Token>
   ```

4. 在 Worker service 的 Railway `Cron Schedule` 設為 `*/5 * * * *`。Railway Cron 使用 UTC、最短間隔為 5 分鐘；每次執行會呼叫內部 Worker API，完成一批資料後結束。
5. Worker service 不需要公開網域；但 `RAGIC_WORKER_URL` 必須能從 Worker service 連線到 Web service。不要把 `RAGIC_API_KEY` 放入 Worker script 或瀏覽器。

即使 Worker 暫時停止、Ragic API timeout 或 Ragic 達到免費版上限，待同步工作仍保留在 PostgreSQL 的 `RagicSyncJob`，下次排程或管理員重新同步時可再次處理；學生點名流程不會因此失敗。

Worker script 預設最多等待 10 分鐘（`scripts/ragic-sync-cron.mjs`）。每筆工作最多呼叫 Ragic API 2–3 次，批次 25 筆在 Ragic 回應偏慢時可能超過 90 秒，因此不要縮短這個上限。排程重疊是安全的：Worker 以 `status in (pending, failed)` 的條件式更新搶佔工作，同一筆工作只會被處理一次；若 Worker 在處理途中中斷，工作會在 30 分鐘後被視為逾時並重新排入重試（這個門檻大於上面 10 分鐘的等待上限，避免誤殺還在跑的批次而造成重複同步）。

重試政策：可重試的錯誤（timeout、網路錯誤、HTTP 5xx／408／425／429）會自動重試，最多 `5` 次；Ragic 明確拒絕的錯誤（HTTP 400／402／409、Sync Key 重複）會標記為永久失敗並停止自動重試，需管理員修正 Ragic 表單或資料後，於管理後台按「重新同步失敗資料」才會再次送出。

管理後台「Ragic 同步」面板會顯示成功／待同步／同步中／失敗數量、失敗清單（學生、課次、錯誤訊息、已嘗試次數、永久失敗或可重試），以及可用於目前學期的日期範圍同步。

#### 管理員「立即同步」

面板的「待處理工作」區塊提供「立即同步」按鈕，讓管理員在調整 Ragic 權限或表單後立刻處理佇列，不必等待下一次 Railway Cron。

- 「立即同步」由管理員登入 Session 授權，只處理**一個批次**（`RAGIC_WORKER_BATCH_SIZE`，預設 25 筆），按下後直接由 Web service 呼叫共用的同步核心，瀏覽器端不會、也不需要取得 `RAGIC_WORKER_TOKEN`。
- 「重新同步失敗資料」與「同步日期範圍」只負責**加入同步佇列**（建立／重設 `RagicSyncJob`），不會立即呼叫 Ragic；需要立即寫入時再按「立即同步」，或等待 Worker 排程。
- 兩條觸發路徑共用同一套核心與 Job Claim 機制：管理員立即同步與 Cron Worker 即使同時執行，同一筆工作也只會被處理一次；Sync Key（`sessionId:studentId`）仍為 Ragic 的唯一鍵，重複執行不會產生重複紀錄。
- 批次內單筆失敗只會讓該筆工作變成 `failed`，不會回復整批已同步資料；剩餘工作繼續留在佇列，可再次按「立即同步」或等待排程重試。

#### Ragic 與計畫書欄位對應

程式使用計畫書指定的環境變數名稱：`RAGIC_TAB_FOLDER`、`RAGIC_SHEET_INDEX`、`RAGIC_FIELD_SYNC_KEY` 與 `RAGIC_FIELD_SESSION_STATUS`。課次日期、簽到時間、最後同步時間必須建立為 Ragic **文字欄位**：Ragic 的 date／datetime 欄位只接受 `yyyy/MM/dd HH:mm:ss` 格式，使用文字欄位才能固定顯示 `YYYY-MM-DD` 與 `YYYY-MM-DD HH:MM:SS`。Session 狀態保存來源系統的 `active`、`closed`、`expired`、`voided` 值。

### 方法三：自建 image 部署到 VPS／雲端

適用於 Zeabur、Fly.io、GCP Cloud Run、AWS ECS、Hetzner VPS 等。

#### 1. 在 Google Cloud Console 設定 OAuth Client

到 [Credentials](https://console.cloud.google.com/apis/credentials) 編輯 OAuth 2.0 Client：

- **Authorized JavaScript origins**：加入 `https://你的網域`
- **Authorized redirect URIs**：加入 `https://你的網域/api/auth/callback/google`

> URI 必須完全一致：`https`（不是 http）、無尾斜線、大小寫一致。每個環境（prod／staging）都要各自加一筆。

#### 2. 建置 image

```bash
docker build \
  -f docker/Dockerfile \
  -t ghcr.io/<owner>/courseattendancerollcall:latest \
  .
```

> `prisma generate` 與 `next build` 可在沒有資料庫連線或登入憑證的環境執行。啟動容器時，再由部署平台注入下列執行時環境變數。

正式環境可從版本的 Docker CI 摘要取得已掃描的 `-migrator` 與 `-web` 映像 digest。先以資料表擁有者的連線資訊執行 `-migrator`，成功後以低權限帳號啟動 `-web`。自行建置時，使用同一份 Dockerfile 指定 `--target migrator` 或 `--target web`。

#### 3. 部署到目標平台

在部署平台設定以下執行時環境變數（必填皆需設定，缺一容器就無法啟動）：

```env
DATABASE_URL=postgresql://user:pass@db-host:5432/rollcall
NEXTAUTH_URL=https://你的網域
NEXTAUTH_SECRET=<openssl rand -base64 48>
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
QR_SECRET=<openssl rand -base64 48>
ADMIN_EMAILS=admin@school.edu
TZ=Asia/Taipei
```

> **反向代理（Nginx／Caddy／Cloudflare）**：本專案在 `src/lib/auth.ts` 已設 `trustHost: true`，反代後仍可正確解析 host。如另有特殊環境，可再加 `AUTH_TRUST_HOST=true`。

##### 來源 IP 與反向代理

用戶端 IP 一律取自轉發標頭，因此 `TRUSTED_PROXY_MODE` 必須與實際部署架構一致。設錯時，用戶端可以自行指定 IP，藉此繞過連線限制規則（IP／國家／ASN）與同 IP 代簽上限，並在稽核紀錄留下假 IP。

| 模式 | 信任的標頭 | 適用情境 |
|------|-----------|----------|
| `cloudflare`（預設） | 只信任 `cf-connecting-ip`／`cf-ipcountry` | 所有流量都經過 Cloudflare，**且** origin 只接受 Cloudflare 的連線（防火牆限制來源為 Cloudflare IP，或使用 Cloudflare Tunnel） |
| `forwarded` | `x-forwarded-for` 最右側欄位 | origin 前方只有一層你自己管理的反向代理（Nginx／Caddy 等），且該代理會覆寫或附加此標頭 |
| `none` | 不信任任何標頭，IP 一律記為空 | origin 直接對外，或無法確認前方代理的行為 |

- 若平台會提供可直接連線的公開網域（例如 Railway 的預設網域），而你又在前面另外掛了 Cloudflare，攻擊者仍可繞過 Cloudflare 直連 origin 並送出偽造的 `cf-connecting-ip`。這種情況請不要使用 `cloudflare` 模式，除非已確認 origin 無法被直連。
- 有啟用任何連線限制規則時，無法辨識來源 IP 的請求會一律被拒絕（fail closed）。改用 `none` 前請先停用所有連線限制規則，否則所有人（包含管理員）都會被擋下。
- 同 IP 代簽上限的行為相反：辨識不出來源 IP 時不會擋人，而是**不會生效**。`none` 模式下這個上限永遠不會套用；其他模式下，沒有帶有效轉發標頭的請求同樣不受它約束。需要這個上限時，請使用能正確取得來源 IP 的模式。

#### 4. 日誌持久化（選用）

掛載 `/app/logs` 以保留稽核日誌的 JSON 檔案：

```bash
docker run -d \
  --name rollcall \
  --env-file .env.production \
  -v /var/log/rollcall:/app/logs \
  -p 3000:3000 \
  ghcr.io/<owner>/courseattendancerollcall:latest
```

### 方法四：CI/CD 自動建置與推送

`.github/workflows/docker-ci.yml` 已設定：
- PR、合併到 `main`、`v*` Tag 與每週排程都會測試並建置三個 AMD64 映像。尚未開 PR 的分支不會觸發，需要時可到 Actions 頁面手動執行。發布前，Trivy 會掃描實際要發布的 OCI 產物，並用相同產物驗證遷移及停機。掃描發現 HIGH／CRITICAL（包括尚無修補的漏洞）時，該次工作不會推送映像。
- 只有 `main` 與 `v*` Tag 會發布映像。測試、掃描與啟停驗證全部通過後，獨立的 `Publish images` 工作才將相同 digest 發布到 GHCR。若已設定 Docker Hub 的兩項 Secret，也會同步發佈到 Docker Hub。
- 預設 `runner` 沿用 `main`、`sha-<commit>`、`latest` 與版本標籤。其餘兩個目標在同一標籤後加 `-web` 或 `-migrator`，例如 `v0.13.5-web`。

需在 GitHub Repo Settings → Secrets 設定（選填）：
- `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN`：若要推送至 Docker Hub

### 資料持久化

本專案有**兩種需要持久化的資料**，部署時務必確認都有正確掛載，否則容器重啟即遺失。

#### 1. PostgreSQL 資料庫（主要資料）

存放：使用者、課程、學生名單、點名 Session、出席記錄、請假、稽核日誌等所有業務資料。應用容器本身不存業務資料，只透過 `DATABASE_URL` 連 DB；即使 app pod 整個重建，資料仍在 DB 端。

| 部署方式 | 持久化路徑 |
|---------|-----------|
| 本地 `docker-compose.yml` | named volume `postgres_data` → 容器內 `/var/lib/postgresql`（PG18 起 `PGDATA` 為其下的 `<version>/docker` 子目錄） |
| Zeabur 內建 PostgreSQL 服務 | 由 Zeabur 自動掛載 PVC，無需手動設定 |
| 自管 VPS | 自行掛載 host 目錄，例如 `-v /data/rollcall-pg:/var/lib/postgresql` |
| 外部 DB（Supabase／Neon／RDS 等） | 依該服務的備份／持久化機制 |

> ⚠️ **PostgreSQL 18 掛載路徑**：`postgres:18` 將 `PGDATA` 移至 `/var/lib/postgresql/<version>/docker`，掛載點必須是其上層的 `/var/lib/postgresql`。若掛在舊的 `/var/lib/postgresql/data`，entrypoint 會偵測到非預期的資料目錄並**直接拒絕啟動**。
>
> 若你的 volume 仍留有 PostgreSQL 16 以前寫入的資料（`/var/lib/postgresql` 下直接是 `PG_VERSION`、`base/` 等），修正掛載路徑後**仍不會啟動**，也**不會**被靜默重新初始化或覆蓋。這類環境請先備份該 volume，再以 `pg_upgrade` 升級或另建新 volume 重新匯入資料。

#### 2. 應用程式日誌檔（稽核雙軌之一）

`src/lib/logger.ts` 透過 winston-daily-rotate-file 寫入 **容器內 `/app/logs/`**：

- 一般應用程式／錯誤日誌：`logs/app-YYYY-MM-DD.log`，保留 90 天。
- 稽核日誌：`logs/audit-YYYY-MM-DD.log`，固定記錄 info 等級，不受 `LOG_LEVEL` 調高影響；保留 732 天，確保不短於兩個曆年。
- 每日輪轉、單檔上限 100MB；輪轉清除在寫檔時觸發，不是準時刪除的排程。
- 事件暫存檔：`logs/spool/`（可用 `EVENT_SPOOL_DIR` 改到其他目錄）。錯誤紀錄與連線封鎖稽核每一筆都會保存；尖峰時超出即時寫入額度的紀錄會先附加到這裡，再由背景排程分批寫入資料庫（每秒最多 5 批、每批 200 筆），寫入成功後才刪除檔案，資料庫寫入異常或失敗原因未明時會保留原檔並自動重試，服務重啟後也會接手處理。因資料格式或欄位驗證而無法保存的個別事件，會連同原因另存為 `*.rejected.jsonl` 並記錄到應用程式日誌（`event_spool_rows_rejected`），供管理員檢查。PostgreSQL 無法保存的字元（NUL 等）會先換成 U+FFFD 再寫入。這個目錄必須位於會保留的磁碟：容器檔案系統若每次部署都重建，尚未寫入資料庫的紀錄會隨容器消失。暫存檔沒有筆數上限，持續的洪水流量會讓暫存檔與資料表持續成長，流量本身的節流請設在應用程式之前（例如 Cloudflare 的速率限制規則）。
- 紀錄的建立時間一律由資料庫在寫入當下決定（保留期限保護規則），分批寫入的紀錄另外記下實際發生時間 `occurredAt`（錯誤紀錄在補充資訊、封鎖稽核在對象欄位）。
- 稽核檔案在資料庫寫入成功後才寫出，包含已儲存的紀錄 ID 與時間，方便對帳；非同步檔案寫入與資料庫**並非原子交易**，程序中止或磁碟故障仍可能造成缺漏。管理操作的稽核改用同一筆資料庫交易提交（見下方「稽核可靠性」），因此不會出現只有檔案、資料庫卻查不到的紀錄。
- 日誌檔目錄不可寫或磁碟已滿時，檔案 transport 的錯誤會被記錄到標準錯誤，不會因為日誌寫入失敗而中斷服務。
- 舊版 `app-*` 檔案不會自動搬移，也無法補回已被 90 天輪轉刪除的歷史稽核。
- 本機檔案可被持有寫入權限的程式或管理員刪改，**不是不可竄改來源**。正式稽核用途請另建下方外部封存。

| 部署方式 | 設定方式 |
|---------|---------|
| 本地 `docker-compose.yml` | 已 bind mount `../logs:/app/logs`（專案根目錄的 `logs/`） |
| Zeabur | Dashboard → Service → **Volumes** → Add Volume，Mount path 填 `/app/logs`，大小建議 ≥ 1 GB |
| Railway | Service → **Volumes** → 新增 Volume，Mount path 填 `/app/logs`（稽核日誌檔與事件暫存檔都在這裡） |
| 自管 VPS | `docker run -v /var/log/rollcall:/app/logs ...` |

> ⚠️ **Zeabur 注意**：容器檔案系統是 ephemeral，未掛 Volume 時每次 redeploy 都會清空 `/app/logs/`，雖然 `AuditLog` 表仍保留資料，但失去檔案軌跡。建議部署時就把 `/app/logs` Volume 加上。

### 紀錄保存與防竄改

此功能僅涵蓋稽核紀錄與錯誤紀錄，**不會清除學生、帳號或出席資料，也不代表取得法規合規認證**。

| 資料 | 最低保存期間 | 到期處理 |
|------|-------------|----------|
| `audit_logs` | 自資料庫寫入起 2 個曆年 | 授權排程分批刪除 |
| `error_events` | 自資料庫寫入起 90 天 | 授權排程分批刪除 |

資料庫會拒絕兩表的內容更新、未到期刪除及整表清空；新增紀錄的保存起點強制使用資料庫 UTC 時間，避免回填舊日期後提早刪除。原有紀錄沿用既有時間，刪除帳號時保留稽核中的操作者識別快照，不再因外鍵連動而修改歷史紀錄。請維持主機時間同步。

> **升級前先備份與封存**：第一次啟用清理即可能刪除既有的到期紀錄，包含舊稽核中的個資。請先確認組織的保存政策、必要外部封存及法律保全需求，再啟用排程。需要延長保存或法律保全時，先停止清理排程；本版沒有逐筆法律保全功能，也不會檢查外部封存是否成功。

#### 1. 稽核可靠性（與異動同交易）

管理操作改成「業務異動與稽核紀錄在同一筆資料庫交易內提交」：角色變更、刪除帳號、刪除學生個資、補登與修改出席、請假、連線規則、允許網域、Session 開啟／修改／重新開啟／作廢、學生綁定與系統設定都適用。稽核寫不進去時整筆異動會回滾，API 回傳錯誤且不會留下「已生效但沒有紀錄」的變更；管理員可安全地重試同一個操作。

- 暫時性錯誤（連線中斷、逾時、連線池逾時、寫入衝突）會自動重試，最多 3 次並採指數退避；非暫時性失敗（例如約束違反）不重試，直接讓該筆操作失敗。
- 交易內失敗一律回滾，只有保證已回滾的衝突（`P2034`／`40001`／`40P01`）才重跑整個交易。連線中斷可能發生在提交之後，重跑會造成重複異動，因此不重試。
- 系統事件（Ragic 同步、連線封鎖）在外部副作用已完成後才寫稽核，重試後仍失敗時不阻斷流程，但會以 `audit_write_lost` 明確告警。請把這個關鍵字納入告警規則，不要只看清理排程。
- 稽核檔案只在資料庫確認寫入後才寫入，因此檔案內容一定是已保存紀錄的副本；檔案寫入失敗只通報，資料庫紀錄不受影響。資料庫仍為稽核的事實來源。

若要驗證此行為，可用真實 PostgreSQL 執行 `RETENTION_TEST_DATABASE_URL=... npm test -- tests/integration/audit-reliability-db.test.ts`（僅指向專用測試資料庫）：測試會確認異動與稽核一起提交，並在稽核寫入被拒絕時確認整筆異動回滾。未提供此變數時該測試會跳過，CI 另有 PostgreSQL 服務強制執行。

#### 2. 分離 migration 與執行帳號

正式部署先用資料表擁有者的 `DATABASE_URL` 執行 `migrator`，再用低權限帳號啟動 `web`。若用預設 `runner` 作為 Web 映像，請在外部遷移成功後設定 `SKIP_STARTUP_MIGRATE=true`。遷移帳號和密鑰只提供給遷移工作。本機 Compose 預設使用開發用管理員帳號。

以下範例假設資料庫為 `rollcall`、schema 為 `public`，已建立獨立的 `rollcall_migrator` 與 `rollcall_app` 角色，所有業務表及保護函式皆由前者擁有。請由 DBA 依實際名稱執行，並於後續 migration 後重新檢查權限：

```sql
ALTER ROLE rollcall_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE CREATE ON DATABASE rollcall FROM rollcall_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, rollcall_app;
GRANT USAGE ON SCHEMA public TO rollcall_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rollcall_app;
REVOKE UPDATE, TRUNCATE, TRIGGER ON audit_logs, error_events FROM rollcall_app;
-- SELECT ... FOR UPDATE SKIP LOCKED 需要至少一個欄位的 UPDATE 權限。
-- 即使只有 id 欄位可取得鎖，保護觸發器仍拒絕所有實際更新。
GRANT UPDATE (id) ON audit_logs, error_events TO rollcall_app;
```

確認 `rollcall_app` **不是** database／schema／table／function owner，也不能繼承、切換至擁有者或其他高權限角色；移除其他角色、PUBLIC 或既有欄位授權帶來的額外權限。上述 SQL 不會轉移既有物件擁有權，也不會自動清理角色繼承關係，從單一帳號改造時須由 DBA 另行處理。若 Web 仍使用 owner 或 superuser，就能停用／刪除保護，因此不能視為可靠隔離。

#### 3. 啟用每日到期清理

1. 用 `openssl rand -base64 48` 產生新的專用密鑰，分別在 Web 與排程服務設定相同的 `LOG_RETENTION_TOKEN`，不得重用其他功能密鑰。
2. 排程服務設定 `LOG_RETENTION_URL=https://你的網域/api/internal/log-retention`。只允許本機回環位址使用 HTTP；不允許網址帶帳密、查詢參數或重新導向。
3. 在排程服務執行 `node scripts/log-retention-cron.mjs`，建議每日一次（例如 cron `0 3 * * *`）。以平台的密鑰管理提供環境變數，不要把密鑰放在命令列或網址。Docker image 內已包含此腳本；Railway／其他排程服務可使用同一 image，覆寫啟動指令。

清理端點僅接受攜帶專用 Bearer 密鑰的 POST；未設定或密鑰短於 32 字元時回傳 503，未授權回傳 401。清理不會隨 Web 啟動自動執行，僅設定密鑰而沒有排程也不會清除。可另以網路存取規則限制此端點。

每次請求每表最多刪除 1,000 筆，以交易鎖避免多個清理工作重疊。刪除及清理摘要會在同一交易提交，摘要寫入失敗就回滾刪除，空批次不新增稽核。排程每次最多送出 20 批、每批逾時 45 秒；跳過重疊工作會正常結束。達到上限仍有可能積壓時以非零狀態結束，請再次執行並監控，不要改成無上限迴圈。

監控每日成功執行時間、跳過次數、刪除筆數、非零退出、401／503／500 及最舊紀錄年齡；長期無排程、重疊、磁碟不足與封存中斷都應告警。每日清理代表到期後仍可能保留至下一次成功執行，不保證期限當下立即刪除。

#### 4. 外部不可竄改封存（須另行部署）

資料庫觸發器不能抵抗 DBA／superuser 或主機管理員，本機雙軌檔案也不是 WORM。本次不會建立外部儲存或自動傳送紀錄；正式環境請由維運另行完成：

- 使用獨立帳戶的收集服務，持續收集資料庫稽核／錯誤紀錄及日誌檔案。資料庫匯出應包含完整紀錄與 ID，使用可恢復的游標、重疊讀取與 ID 去重，定期對帳補回程序重啟或寫檔失敗造成的缺漏，不可只封存清理摘要。
- 寫入支援保留鎖的物件儲存，例如啟用版本控制及 Object Lock **Compliance mode** 的專用儲存桶；稽核物件至少保留 2 曆年，錯誤物件依核定的 90 天政策設定，必要時加法律保全。先驗證供應商的鎖定語意及不可逆影響，再上正式環境。
- Web／排程不得持有刪除、覆寫、縮短保留期限或繞過保留鎖的權限。封存寫入身分與儲存管理身分分離，僅開放必要的新增權限，限制讀取及加密金鑰管理權限。
- 每批建立含 ID 範圍、筆數、時間區間及內容雜湊的 manifest，保存於獨立受保護位置並定期驗證。僅將雜湊與可改寫檔案放在同一台機器，無法提供可信防竄改證據。
- 封存延遲、缺漏、驗證失敗或金鑰失效時告警並暫停清理；先確認到期範圍已完成必要封存再恢復。本版清理端點**沒有封存確認閘門**，此程序須由外部維運控制。
- 對資料庫備份、副本及匯出另訂存取／保存／到期刪除政策，避免主庫清除後備份仍無期限保留個資；法律保全與實際法域要求應由組織確認。

#### 5. 驗收及復原

先在測試環境以實際 runtime 帳號驗證：更新／提前刪除／TRUNCATE 被拒絕、不能停用觸發器、到期紀錄可刪除、帳號刪除不修改舊稽核，以及排程重試不影響未到期資料。以低權限身分嘗試刪除或縮短外部物件保留期，確認被拒絕；再從封存取回資料、比對 ID／筆數／雜湊並驗證授權與追蹤紀錄。

程式庫的真實 PostgreSQL 回歸測試可用 `RETENTION_TEST_DATABASE_URL=... npm test -- tests/integration/log-retention-db.test.ts` 執行；只能指向專用測試資料庫，需有建立 schema 與角色的權限。測試會套用完整 migration 並移除其獨立 schema／角色；未提供此變數時跳過，CI 另有 PostgreSQL 服務強制驗證。

備份恢復應由獨立管理員在隔離環境執行，保留原始時間及保護函式／觸發器；不得為了匯入歷史時間而開放 Web 繞過保護。若需受控匯入，使用離線管理工作並在開放服務前重新啟用所有保護、核對保存時間及封存 manifest。恢復完成後，先人工確認到期範圍與保全要求，再重啟清理。

### 常見問題

| 錯誤訊息 | 原因 | 解法 |
|---------|------|------|
| `UntrustedHost: Host must be trusted` | Auth.js 不信任請求的 host（多發生於反向代理後） | 確認 `src/lib/auth.ts` 內 `trustHost: true` 已啟用；或設環境變數 `AUTH_TRUST_HOST=true` |
| `redirect_uri_mismatch` (Google 400) | Google OAuth Client 未登記實際 callback URL | 到 Google Cloud Console 新增 `https://<host>/api/auth/callback/google` |
| `The table public.accounts does not exist` | 資料庫從未跑過 migration | 確認容器使用最新 image（已內建啟動時 migrate），或用對應版本的 `migrator` 映像啟動遷移 |
| `Server error: There is a problem with the server configuration` | NextAuth 必填環境變數缺失（最常見 `NEXTAUTH_SECRET`） | 檢查所有必填變數，重啟容器 |
| 容器啟動後立即退出，log 顯示 `P1001` | runner 無法連線 `DATABASE_URL` | 檢查 DB host／port／防火牆／DB 是否 healthy |
| 重新部署後稽核日誌檔案不見 | `/app/logs` 未掛 Volume | 依上方「資料持久化 §2」加掛 Volume |

## 授權

本專案目前為內部開發，授權條款待定。
