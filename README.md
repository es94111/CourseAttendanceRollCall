# 課程點名系統 · Course Attendance Roll Call

授課者開啟點名、投影動態 QR Code，學生用已綁定的 Google 帳號掃碼簽到。授課者能即時核對實到人數，課後補登、登記請假或匯出出席表。也能用三名模擬學生練習開場、簽到和更正。

[快速開始](#快速開始) · [本機服務](#啟動本機服務) · [Docker 部署](#docker-部署) · [故障排除](#常見問題) · [開發代理指引](./AGENTS.md) · [安全通報](./SECURITY.md)

**v0.15.2**　[本版升級與還原](./docs/RELEASE-v0.15.2.md) · [版本紀錄](./changelog.json) · [正式發行版](https://github.com/es94111/CourseAttendanceRollCall/releases)

## 第一次點名

| 我想做的事 | 操作與確認方式 |
| --- | --- |
| 先試一次 | 用有開場權限的帳號登入授課者工作區，選「新增測試課程」→「開始測試點名」。每門有三名模擬學生，可同時開多門。測試點名只在分頁內運作，不送出請求。重新整理會清掉模擬紀錄，瀏覽器保留已存的設定。 |
| 正式上課 | 建立課程，加入學生並核對 Google Email。在「今日點名」頁的課程卡選擇「開放時長」，按「開始點名」並投影。每門課同時只能開一場，不同課可並行。 |
| 請人代開 | 管理員在開場前，指定另一個已登入過本站的 Google 帳號，另行通知對方用自己的帳號登入。學生在「我的出席記錄」、工作人員在「今日點名」找到「代開任務」，選「代開本堂點名」。委託限當日開場一次，能投影及看實到人數。收回委託後，已開的場次仍會繼續。 |
| 學生簽到 | 掃描當下的 QR Code，使用名冊綁定的帳號登入，確認畫面上的簽到結果。登入後可在學生專區查自己的紀錄。需要更正時，將錯誤代碼私下告知授課者。 |
| 課後核對 | 先看未簽到名單，再視情況補登、更正或登記請假。匯出 CSV 時，每列一位學生、每欄一場點名。學生數 × 場次數不可超過 30,000 格。匯出含個資，只交給獲授權的人。 |

**遲到看正式上課時間。** 臺北時間 09:00 上課、門檻 10 分鐘，即使到 09:05 才開放，09:10:00 仍準時，09:10:01 才算遲到。開放時長決定何時截止。正式課的上課時間與門檻存於課程，快捷時長由目前瀏覽器依帳號和課程記住。

**實到只算準時和遲到。** 例如測試課甲有一人準時、一人遲到、一人請假，畫面會顯示實到 2 / 3（67%）、請假 1、未簽到 0。另一門剛開的測試課乙仍有 3 人未簽到。點名畫面分開顯示請假、缺席和未簽到。匯出時，[CSV](./src/lib/csv.ts) 會把沒有紀錄的格子填成 `absent`，請先核對名單。

<details>
<summary>查看匯入名冊的 CSV 範例</summary>

```csv
學號,姓名,Google Email
DEMO001,測試學生甲,student-a@example.test
DEMO002,測試學生乙,student-b@example.test
```

以上帳號僅示範格式，無法登入。匯入時「姓名」必填。正式簽到前請核對選課和帳號綁定，單憑同名無法簽到。參見[匯入處理](./src/app/api/students/import/route.ts)與[簽到流程](./src/app/api/attendance/route.ts)。

</details>

## 快速開始

**只想驗證程式時，做到這一節即可。** 在乾淨的工作目錄使用 Node.js 26 和 npm。以下以 macOS 或 Linux 的 shell 為例，後續命令都在儲存庫根目錄執行。下載範例需要 Git 和已登入的 GitHub CLI（`gh`）。已有本機專案可略過下載。

```bash
gh repo clone es94111/CourseAttendanceRollCall
cd CourseAttendanceRollCall
```

不需建立 `.env`、啟動資料庫或取得 Google 憑證。先確認終端機沒有載入正式環境的變數。以下步驟依序安裝鎖定的套件、產生 Prisma Client、檢查格式與程式、執行測試及型別檢查。

```bash
node --version
npm ci
npm run prisma:generate
npm run check -- --error-on-warnings
npm test
npx tsc --noEmit
```

每個命令都應成功結束。以 Vitest 最後的摘要判斷有無失敗。[啟動測試](./tests/unit/lib/startup-migrate.test.ts)會模擬 `P1001` 和 `P3009`，執行中可能印出這兩個代碼。**沒設定 `RETENTION_TEST_DATABASE_URL` 時，四份資料庫測試會跳過**，涵蓋代開、課程權限、稽核交易和日誌保存。部分測試會在 `127.0.0.1` 開臨時連接埠。遇到 `listen EPERM` 時，請在允許本機連線的測試環境重跑。

### 進一步驗證

| 要驗證什麼 | 從根目錄執行 |
| --- | --- |
| 遲到、實到與兩門測試課互不干擾 | `npm test -- tests/unit/lib/quick-rollcall.test.ts tests/unit/components/TodayRollCall.test.tsx` |
| PostgreSQL 交易與權限 | 先透過本機環境設定 `RETENTION_TEST_DATABASE_URL`，再跑 `npm test -- tests/integration/*-db.test.ts`。確認四份測試檔均執行。 |
| 全部測試 | 使用同一專用測試庫跑 `npm test`，同時查看失敗和跳過數。 |
| 正式模式建置 | `npm run build`。建置完成後仍須分別驗證啟動、資料庫和登入。 |

資料庫測試會建立並移除獨立的 schema 和角色。只用**可拋棄的專用 PostgreSQL 測試庫**，帳號需要有建立 schema 和角色的權限。請勿指向開發用的課程庫、共用環境或正式站。`DATABASE_URL` 供應用程式使用，不會自動啟用這四份測試。

## 啟動本機服務

先完成[快速開始](#快速開始)的安裝和產生步驟。本機建議讓 Node.js 跑網頁，Docker Compose 只跑 PostgreSQL。已有獨立的本機 PostgreSQL 空庫可略過 Compose。

### 1. 設定開發環境

根目錄已有 `.env` 時請保留並逐項比對[設定範本](./.env.example)。新目錄可執行以下命令，然後自行編輯 `.env`。

```bash
cp -n .env.example .env
```

| 設定 | 本機用途 |
| --- | --- |
| `POSTGRES_PASSWORD`、`DATABASE_URL` | Compose 使用帳號 `postgres`、資料庫 `rollcall`、主機 `127.0.0.1:5432`。請自行用 `openssl rand -hex 24` 產生密碼並同步填入兩處。自備資料庫改用實際本機網址，移除未使用的密碼佔位值。 |
| `NEXTAUTH_SECRET`、`QR_SECRET` | 登入和 QR 簽章各用不同的隨機值。請自行分別執行 `openssl rand -base64 48`。啟動會拒絕短於 32 位元組、過於規律或仍為佔位文字的值。 |
| `NEXTAUTH_URL`、`TZ` | 使用 `http://localhost:3000` 和 `Asia/Taipei`。 |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | 真正登入需要開發用的 Google OAuth 網頁應用程式憑證。登記的重新導向網址須完全符合 `http://localhost:3000/api/auth/callback/google`。 |
| `ADMIN_EMAILS` | 逗號分隔的管理員帳號。新帳號首次登入前先填入授權的測試信箱，既有帳號保留原角色。 |
| `TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY` | `npm run dev` 可同時留空。正式模式登入需要兩者，詳見 [Docker 部署](#docker-部署)。 |

使用 Compose 的連線格式為 `postgresql://postgres:<本機密碼>@127.0.0.1:5432/rollcall`。請替換整個 `<本機密碼>`。本機直連時用 `TRUSTED_PROXY_MODE=none`，保留 `RAGIC_ENABLED=false`，不啟用資料清理排程。請勿在聊天、提交或截圖中留下密鑰。啟動前核對終端機及其他 `.env*` 設定，確認 Prisma 和 Next.js 都會連到同一個本機開發庫。

### 2. 啟動資料庫和網頁

使用 Compose 時先確認 5432 埠可用，專案名稱 `rollcall-dev` 未被其他環境占用。以下命令只啟動 [Compose](./docker/docker-compose.yml) 中的 `db`，等到健康檢查通過。

```bash
docker compose -p rollcall-dev --env-file .env -f docker/docker-compose.yml up -d --wait db
```

**確認目標資料庫後再執行。** `migrate deploy` 只套用儲存庫現有的遷移。應用程式在[啟動時](./src/lib/startup-migrate.ts)預設也會檢查並套用尚未執行的遷移。

```bash
npx prisma migrate deploy
npm run dev -- --hostname 127.0.0.1
```

只有在開發資料表變更時才使用 `npm run prisma:migrate`。它會執行 `prisma migrate dev`，需要一個供比對用的影子資料庫。修改 schema 後另跑 `npm run prisma:generate`。遇到資料庫重設提示時先停下來確認資料與連線目標。[Prisma 7 遷移說明](https://www.prisma.io/docs/cli/v7/migrate/dev)

### 3. 確認結果

另開終端機執行以下檢查。如果開發伺服器使用其他連接埠，請一起調整網址和登入設定。

```bash
curl --fail --silent --show-error http://localhost:3000/api/health
```

1. [健康檢查](./src/app/api/health/route.ts)回 HTTP 200 和 `{"status":"ok","db":"connected"}`，表示資料庫可回應簡單查詢。
2. 開啟[本機登入頁](http://localhost:3000/login)，確認可看到 Google 登入和掃碼入口。看到按鈕只代表頁面能載入。
3. 已設定 Google 憑證時，再用核准的測試帳號登入。確認授課者可進工作區、學生可看自己的紀錄。先用「新增測試課程」核對上面的三人案例。

完成後用 `Ctrl+C` 停止網頁。若是這次啟動的 Compose 資料庫，執行 `docker compose -p rollcall-dev --env-file .env -f docker/docker-compose.yml stop db`，保留資料卷。

## 開發流程

這個專案使用 Next.js App Router、TypeScript、Auth.js、Prisma 和 PostgreSQL。即時點名與統計使用伺服器推送事件（SSE）。介面支援繁體中文、英文及明暗主題。

**角色規範與現況有差異。** [專案憲法](./.specify/memory/constitution.md)第 IV 節仍規定管理員與學生兩種角色。[現行權限程式](./src/lib/permissions.ts)另有工作人員 `user`，依授權和課程範圍操作。驗證時要分別檢查管理員 `admin`、工作人員 `user` 和學生 `student`。單次代開是限時委託，不會變更角色。要變更角色設計，請先依憲法的治理流程修訂規範或在計畫的「複雜度追蹤」記錄例外理由。

- Codex 使用根目錄的開發指引。[CLAUDE.md](./CLAUDE.md) 以 `@AGENTS.md` 匯入同一份規則，更新時只需修改 [AGENTS.md](./AGENTS.md)。
- 要找程式和對應測試，從 [AGENTS.md](./AGENTS.md#按任務找測試) 開始。命令定義見 [package.json](./package.json)，版本以 [changelog.json](./changelog.json) 的 `currentVersion` 和發行標籤核對。
- 新功能依[專案憲法](./.specify/memory/constitution.md)先寫[規格](./specs/001-course-attendance-rollcall/spec.md)、釐清並確認，再寫[計畫](./specs/001-course-attendance-rollcall/plan.md)、拆任務及測試先行實作。文件以繁體中文撰寫。
- 一般程式問題可查[既有 Issues](https://github.com/es94111/CourseAttendanceRollCall/issues)，以虛構資料描述預期與實際結果。疑似資料外洩或權限問題請走[安全通報](./SECURITY.md)。

## Docker 部署

[Dockerfile](./docker/Dockerfile) 產生三種映像。先核對[本版升級與還原步驟](./docs/RELEASE-v0.15.2.md)，避開進行中的課堂，備妥可還原的資料庫備份、目前映像的 digest 和相符的設定。不要把機密打包進映像。

| 部署方式 | 遷移與啟動順序 |
| --- | --- |
| 單一 `runner` | 預設目標。啟動時先套用遷移，再提供網頁。適合能在啟動時執行遷移的環境。 |
| 分離 `migrator` 和 `web` | 以資料表擁有者執行一次同版 `-migrator`，成功後再用低權限帳號啟動 `-web`。`web` 預設跳過遷移。已在外部完成遷移才可對 `runner` 設 `SKIP_STARTUP_MIGRATE=true`。 |

自行建置時，從根目錄指定目標。以下命令只建置本機映像。

```bash
docker build -f docker/Dockerfile --target runner -t rollcall:local .
```

[Docker CI](./.github/workflows/docker-ci.yml) 會驗證 AMD64 和 ARM64 的三種映像。PR 會觸發檢查。推送到 `main` 或 `v*` 標籤時，測試、兩種架構的掃描及啟停驗證都通過後才發布至 GHCR，另有設定時同步到 Docker Hub。部署時選定對應版本和映像 digest。使用 ARM64 時請選 v0.14.3 起的雙架構發行版。

### 正式登入與啟動檢查

1. 在部署平台設定[環境變數](./.env.example)。`DATABASE_URL` 指向對應環境，`NEXTAUTH_URL` 使用瀏覽器實際連線的 HTTPS 網址。為登入與 QR 碼分別設定獨立密鑰，所有副本使用同一組設定。
2. 在 Google OAuth 用戶端登記實際來源及 `https://你的網域/api/auth/callback/google`。正式模式須同時注入 `TURNSTILE_SITE_KEY` 和 `TURNSTILE_SECRET_KEY`，否則[登入流程會拒絕登入](./src/lib/turnstile.ts)。
3. 核對代理、[持久化路徑](#資料持久化)與資料庫角色。更新後逐一驗證副本的 `/api/health`，再驗證公開登入頁、授權測試帳號及投影的即時更新。保留串流連線所需的停止時間，Compose 預留 30 秒。
4. 本機若連網頁一起容器化，注意基本 Compose 的 `app` 沒有傳入 Turnstile 兩個變數。另加 [docker-compose.local.yml](./docker/docker-compose.local.yml) 會傳入兩者，且改用指定的已發布映像。要測目前分支，請用[本機開發流程](#啟動本機服務)，或為自行建置的容器另行注入所需變數。

### 本機用 Docker 啟動整套服務

以下示範在隔離的本機環境全新安裝，使用預建映像。**既有安裝請沿用原來的 Compose 專案名稱、設定和資料卷。** 改用範例的 `rollcall-local` 可能會接到另一組空資料卷。先用 `docker compose ls -a` 核對專案名稱。

在根目錄依[本機設定](#啟動本機服務)準備 `.env`，登入另需填妥兩個 Turnstile 設定。兩份 Compose 設定都沒有將 `TRUSTED_PROXY_MODE` 傳給網頁容器。以下函式為本機直連補上 `none`，並將網頁埠限於本機。請在同一個 Bash 終端機執行，使用支援 [`!override`](https://docs.docker.com/reference/compose-file/merge/) 的 Docker Compose。先核對映像名稱，再用 Docker Buildx 查詢 Docker Hub，這一步不啟動服務。

```bash
rollcall_local_compose() {
  docker compose -p rollcall-local --env-file .env \
    -f docker/docker-compose.yml -f docker/docker-compose.local.yml -f - "$@" <<'YAML'
services:
  app:
    environment:
      TRUSTED_PROXY_MODE: "none"
    ports: !override
      - "127.0.0.1:3000:3000"
YAML
}
rollcall_local_compose config --images
docker buildx imagetools inspect es94111/courseattendancerollcall:v0.15.2
```

確認清單有 `linux/amd64` 與 `linux/arm64`，記下映像的 digest。若查不到指定版本，先保留現有環境，依[本版說明](./docs/RELEASE-v0.15.2.md)核對發布狀態。

確認 `rollcall-local` 尚未使用，3000 和 5432 埠皆可用，且[日誌目錄](#資料持久化)可寫入。啟動後會自動套用資料庫遷移。

```bash
rollcall_local_compose up -d --wait
rollcall_local_compose exec -T app node -p 'process.env.TRUSTED_PROXY_MODE'
curl --fail --silent --show-error --retry 12 --retry-delay 2 --retry-connrefused http://localhost:3000/api/health
```

`--wait` 會等待資料庫健康和網頁容器運行。第二行應印出 `none`。等健康檢查回 HTTP 200、`db` 為 `connected`，再開啟[登入頁](http://localhost:3000/login)驗證測試帳號。測試完成後執行 `rollcall_local_compose stop`，保留資料卷。

### 來源 IP 與反向代理

依[實際取得來源 IP 的程式](./src/lib/request-ip.ts)設定 `TRUSTED_PROXY_MODE`。先確認請求進入應用程式前經過哪些代理，再啟用連線規則。

| 模式 | 適用前提 | 取得的來源 |
| --- | --- | --- |
| `cloudflare`（預設） | 所有流量經 Cloudflare，來源站僅接受其連線 | `cf-connecting-ip` 與 `cf-ipcountry` |
| `forwarded` | 信任的反向代理正確處理轉送標頭 | `x-forwarded-for` 從右側起第一個有效 IP |
| `none` | 本機直連或不採信轉送標頭 | 不記錄來源 IP |

有生效的連線規則卻無法判定 IP 時，[連線檢查](./src/lib/connection-access.ts)會拒絕請求。同 IP 簽到人數限制則需要有效 IP 才能生效。正式變更前先在隔離環境以授課者和學生兩種身分驗證。

### 資料持久化

| 資料 | 儲存位置及操作要點 |
| --- | --- |
| 課程、帳號、名冊、點名、稽核與同步工作 | PostgreSQL。Compose 的 PostgreSQL 18 把 `postgres_data` 掛至 `/var/lib/postgresql`。舊主版本資料卷請先備份並依升級程序移轉，勿直接改掛載路徑沿用。 |
| 應用程式和稽核檔 | 容器的 `/app/logs` 須可供 UID 100、GID 101 寫入。Compose 掛至專案的 `logs/`。依[輪替設定](./src/lib/logger.ts)，應用程式檔保留 90 天，稽核檔保留 730 天。兩者每日輪替，單檔上限 100 MB。 |
| 錯誤與連線封鎖事件暫存 | 預設 `logs/spool/`。若用 `EVENT_SPOOL_DIR` 改到別處，另掛持久磁碟。每輪最多補寫 5 批，每批 200 筆。 |

**暫存有上限。** [暫存程式](./src/lib/event-spool.ts)檢查到 500 個檔案或 100 MiB 時，會捨棄新到的暫存事件並記錄 `event_spool_full`。監看容量、`event_spool_backlog` 和 `event_spool_flush_failed`。個別遭拒的紀錄另存 `*.rejected.jsonl`，保留 30 天，請在到期前檢查原因。資料庫停寫時也要留意入口流量。

### 紀錄保存與防竄改

使用 [`withAuditTransaction`](./src/lib/audit.ts) 的管理異動與稽核共用一筆交易。稽核寫入失敗時，該筆異動一併回滾。檔案副本在資料庫提交後才寫入，可能因中斷而缺漏，請以資料庫紀錄對帳。

[CSV 名冊匯入](./src/app/api/students/import/route.ts)逐列提交，最後才寫入整批摘要。摘要寫入失敗會記錄 `audit_write_lost`，已匯入的列仍會保留。請先核對匯入結果和名冊，再決定要補哪些列。已發生的外部事件也要監看同一告警。

資料庫自寫入時間起保護 `audit_logs` 兩個曆年、`error_events` 90 天。資料庫的曆年與檔案的固定天數可能不同。清理排程另會整理過期的 QR 認領與 Turnstile 驗證資料，不會一併清除學生、帳號或出席資料。詳見[資料庫保護規則](./prisma/migrations/20261016000000_log_retention_protection/migration.sql)與[清理程式](./src/lib/log-retention.ts)。

<details>
<summary>資料庫管理員參考範例，分離遷移與應用程式角色</summary>

以下沿用 `rollcall` 資料庫與 `public` schema。前提是 `rollcall_migrator` 和 `rollcall_app` 已獨立建立，前者持有業務表與保護函式。請由資料庫管理員核對實際權限、其他使用者及 `PUBLIC` 的影響後，在隔離環境驗證。每次遷移新增物件後重新核對。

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

這段 SQL 不會移轉物件所有權或清理角色繼承。確認執行帳號無法切換成擁有者、修改保護函式或繼承其他高權限角色。資料庫與主機管理員仍可影響本機紀錄。若需不可改寫的封存，另用獨立帳號、具保留鎖的儲存空間和可核對筆數、識別碼與雜湊的清單。定期在隔離環境演練還原，保留原始時間和保護機制。

</details>

### 選用排程

**每個獨立排程服務都要設定與 Web 相同的 `NEXTAUTH_URL`。** [共用檢查](./scripts/cron-config.mjs)讀取排程程序自己的環境。若 `NEXTAUTH_URL` 與備用的 `AUTH_URL` 都未設定，只接受本機回環位址的 HTTP 3000 埠。

下表中的排程網址要填完整的 HTTPS 網址，與 Web 同協定、主機及連接埠，使用指定路徑，不含帳密、查詢字串或片段。每種排程各用一個至少 32 字元的高強度隨機權杖，只注入 Web 與對應的排程服務。

| 工作 | 排程服務除了 `NEXTAUTH_URL` 還需要 | 驗收方式 |
| --- | --- | --- |
| Ragic 單向同步 | [ragic-sync-cron.mjs](./scripts/ragic-sync-cron.mjs) 使用 `RAGIC_WORKER_URL` 指向 `/api/internal/ragic/worker`，搭配 `RAGIC_WORKER_TOKEN` | 先在測試表核對一筆工作從待同步變為成功，重送同一筆不應增加重複列。 |
| 到期清理 | [log-retention-cron.mjs](./scripts/log-retention-cron.mjs) 使用 `LOG_RETENTION_URL` 指向 `/api/internal/log-retention`，搭配 `LOG_RETENTION_TOKEN` | 先在隔離環境核對到期與未到期紀錄、清理摘要、跳過批次和退出狀態。 |

<details>
<summary>Ragic 的欄位、手動同步與重試</summary>

Web 端啟用 `RAGIC_ENABLED=true`，依[設定範本](./.env.example)填入官方主機、服務帳號、表單、`RAGIC_FIELD_*` 及 API 金鑰。API 金鑰只留在 Web 伺服器。課次日期、簽到時間、最後同步時間使用文字欄位，Sync Key 使用 `sessionId:studentId`。

排程主機須能連到 Web。使用相同版本的程式或映像，注入上表設定。從專案根目錄執行 `node scripts/ragic-sync-cron.mjs`，每次處理一批後結束。若要持續同步，請在排程器另設週期，例如每 5 分鐘一次（標準五欄 Cron 為 `*/5 * * * *`）。設定上一批仍在執行時略過本次觸發，並在測試環境確認首批結束、下一批能按時啟動。

Web 端的 `RAGIC_WORKER_BATCH_SIZE` 預設 25，範圍 1 到 100。「立即同步」會處理一批，「重新同步失敗資料」及日期範圍同步只把工作排入佇列。學生簽到不等待 Ragic API。

[同步程式](./src/lib/ragic-sync.ts)以 PostgreSQL 保存工作。可重試項目最多嘗試 5 次。遇到永久失敗或達上限時，先檢查權限、欄位與資料再重新排入。排程腳本最多等待 10 分鐘，處理中超過 30 分鐘的工作可由後續批次接手。

</details>

<details>
<summary>啟用到期清理前必讀</summary>

首次執行 `node scripts/log-retention-cron.mjs` 就可能刪除既有的到期紀錄。先確認保存政策、需保全的資料、備份和外部封存均已核准及驗證。程式不會替你查驗封存。若需保全或封存中斷，先暫停清理，確認完整後再恢復。

只設權杖不會自動執行。排程可每日一次，每批每張日誌表最多 1,000 筆，每次最多 20 批。監控最後成功時間、刪除量、最舊紀錄、排程失敗及 `turnstileCleanupFailed`。清理依成功執行的時間生效。

</details>

## 常見問題

| 現象 | 先確認 |
| --- | --- |
| 找不到 Prisma Client 或型別 | 使用鎖檔安裝後執行 `npm run prisma:generate`，核對 Node.js 版本。 |
| `P1001` 或健康檢查回 503 | 核對 PostgreSQL 是否已就緒。主機端使用 `127.0.0.1`，Compose 內的應用程式使用服務名 `db`。 |
| 健康檢查成功，但網頁找不到資料表 | 核對 Prisma 與應用程式連到同一個資料庫，在已確認的本機開發庫執行 `npx prisma migrate status`。 |
| `UntrustedHost` 或 `redirect_uri_mismatch` | 核對 `NEXTAUTH_URL`、瀏覽器網址和 Google 登記的回呼網址，包括協定、埠號和結尾斜線。 |
| 看得到登入頁卻顯示「登入驗證尚未設定」 | 檢查正式模式的 Turnstile 兩個值是否都已注入執行中的 Web 容器。 |
| 學生已登入卻無法簽到 | 私下核對該帳號的 Google Email、學生綁定、選課名單與當前場次，勿在公開 Issue 貼出個資。 |
| 教室共用 Wi-Fi 時出現 `IP_SHARE_LIMIT_EXCEEDED` | 請管理員核對「連線限制」。每個有效 IP 每場預設最多 3 位不同學生。[後台設定](./src/lib/system-settings.ts)優先，沒有有效設定時才讀 `MAX_ATTENDANCE_PER_IP_PER_SESSION`。 |

## 授權

本專案授權條款待定。
