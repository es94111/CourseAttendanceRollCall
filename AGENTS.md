# 課程點名系統的開發指引

適用於本儲存庫。以繁體中文撰寫文件、回報與提交訊息。介面沿用現有中英文翻譯機制，授課者畫面使用角色稱呼。

## 先界定這次要改的行為

1. 從儲存庫根目錄確認 `git status --short --branch`、`git diff` 和 `git diff --cached`。保留既有修改，找出受影響的操作、角色與預期結果。只改本次需求涵蓋的檔案。
2. **新功能**依[專案憲法](./.specify/memory/constitution.md)走 Spec Kit。寫出授課者與學生情境。依序執行 `/speckit-specify`、必要時 `/speckit-clarify`，使用者確認規格後再進入 `/speckit-plan`、`/speckit-tasks`、`/speckit-implement`。若工具沒有這些指令，依同一順序讀取 `.github/agents/` 的[各階段指引](./.github/agents/speckit.specify.agent.md)，搭配 `.specify/templates/` 的[範本](./.specify/templates/spec-template.md)完成各步驟。
3. **修錯**先用最小案例重現。新功能與修錯都要先寫測試，請使用者確認測試情境，再觀察測試是否因預期原因失敗。實作到測試通過後重構。新功能、跨元件通訊與共用資料結構變更須有相應的整合測試。除非需求已變，保留原有斷言。
4. **只改文件**時，直接核對命令、相對連結、錨點與現行程式。只有獲准發版才更新版本標記，勿順帶更新依賴或產生遷移。若舊規格和實作有落差，說明兩者及影響，勿藉文件工作修改產品規則。

<!-- SPECKIT START -->
查原始需求或設計時，從[功能規格](./specs/001-course-attendance-rollcall/spec.md)和[實作計畫](./specs/001-course-attendance-rollcall/plan.md)開始。描述現況時另核對同一提交的程式、測試和[版本紀錄](./changelog.json)。
<!-- SPECKIT END -->

## 按任務找測試

下表用根目錄相對路徑。先跑對應案例，例如 `npm test -- tests/unit/lib/quick-rollcall.test.ts`。涉及多列就一起驗證。標有 **DB** 的測試需要獨立 PostgreSQL。

| 改動 | 要保留的行為與程式入口 | 優先執行 |
| --- | --- | --- |
| 開場、掃碼與遲到 | `src/app/api/attendance/route.ts` 將 `officialStartTime` 傳給 `src/lib/attendance-status.ts`。臺北時間以正式上課時間加門檻判定，等於門檻仍準時。開放長度只管何時截止。 | `tests/unit/lib/quick-rollcall.test.ts`、`tests/integration/attendance.test.ts` |
| 登入與學生綁定 | `src/lib/auth.ts` 與 `src/app/api/attendance/route.ts` 分別處理登入和簽到。核對帳號綁定、選課及場次狀態，勿按姓名自動配對。 | `tests/unit/lib/auth-signin.test.ts`、`tests/integration/attendance.test.ts` |
| 今日點名、投影、即時人數 | `src/lib/rollcall-summary.ts` 的實到只加準時與遲到。請假、缺席、未簽到分列。核對初始畫面、即時更新及關場後更正。`src/components/admin/TestRollCall.tsx` 的模擬名單分課隔離，不發送請求。 | `tests/unit/components/TodayRollCall.test.tsx`、`tests/integration/session-lifecycle.test.ts` |
| 開場、重開與代開 | 每課最多一場進行中，不同課可並行。檢查 `src/lib/course-lifecycle.ts` 與 `src/app/api/rollcall-handoffs/route.ts` 的交易、鎖定次序與授權。代開限當日開一次，不授予後台或名冊權限，收回不關場。 | `tests/integration/session-lifecycle.test.ts`、`tests/integration/rollcall-handoffs-db.test.ts` **DB** |
| 權限與共用名冊 | `src/lib/permissions.ts` 的 `restrictedCourseIds` 為 `null` 時不限課程，`[]` 代表一門都不可存取。依 `src/lib/actor-scope.ts`、`src/lib/student-scope.ts` 在寫入交易內重查權限與跨課資料。能看見學生不等於能更改其身分。 | `tests/unit/lib/permissions.test.ts`、`tests/integration/course-scope-revocation-db.test.ts` **DB** |
| 補登、統計與匯出 | `src/lib/attendance-time.ts` 保留原簽到時間。已結束、逾時或作廢且原值為空時維持空值。分開檢查單場實到和 `src/lib/attendance-stats.ts` 的學期比率，更新統計串流時另跑 `tests/integration/statistics-stream.test.ts`。匯出保留授權、個資提醒及稽核。 | `tests/unit/lib/attendance-time.test.ts`、`tests/unit/lib/attendance-stats.test.ts`、`tests/integration/export.test.ts` |
| 稽核、錯誤與保存 | `src/lib/audit.ts` 的 `withAuditTransaction` 在稽核失敗時回滾異動。CSV 名冊逐列提交，摘要寫入失敗不回滾已匯入的列，另跑 `tests/unit/lib/audit-coverage.test.ts`。錯誤事件另驗證暫存補寫。 | `tests/integration/audit-reliability-db.test.ts` **DB**、`tests/integration/log-retention-db.test.ts` **DB**、`tests/unit/lib/event-spool.test.ts` |
| Ragic | 沿用 `src/lib/ragic-sync.ts` 的佇列。學生點名不等待外部 API。驗證排程與手動同步的分工，使用模擬服務。 | `npm test -- tests/integration/ragic` |

## 驗證與交付

- **首次安裝**用 Node.js 26，在乾淨目錄跑 `npm ci`、`npm run prisma:generate`。沿用已安裝環境時，按鎖檔和 schema 的變更更新。啟動服務前先看 [README 的本機設定](./README.md#啟動本機服務)，啟動預設會套用遷移。
- **程式變更**在聚焦測試通過後依序跑 `npm run check -- --error-on-warnings`、`npm test`、`npx tsc --noEmit`。畫面、路由或建置變更再跑 `npm run build`。介面改動用合成資料核對手機、桌機及受影響角色。只跑單元測試時不可聲稱已驗證畫面或 Google 登入。
- **資料庫**只讓 `RETENTION_TEST_DATABASE_URL` 指向可拋棄的專用測試庫。未設定時四份 `*-db.test.ts` 會跳過，列出缺口。改 schema 要新增版本化遷移，重新產生 Prisma Client 並驗證空庫升級。改 Prisma 版本時對齊根目錄及 `docker/prisma-cli/` 的兩份鎖檔，對照 [CI](./.github/workflows/docker-ci.yml)。
- **資料與授權**只用虛構資料。部署目標以使用者指定的環境為準，勿從舊設定檔推定現行平台。遇到疑似外洩依 [SECURITY.md](./SECURITY.md) 處理。不得公開學生資料、憑證或有效點名連結。未經明確授權，不碰正式服務、不實際同步或清理資料、不推送或合併、不建立公開 PR、Tag 或 Release。升級提示只在核准的升級任務內執行。
- **交付前**檢查 `git diff --check`、最終差異與新增檔，排除無關的產生檔。說明改變的行為、實跑命令、通過／失敗／跳過數和未驗證項目。
- **獲准開 PR** 時以 `main` 為預設目標，先查重並提供完整差異供審閱。推送到 `main` 或 `v*` 標籤會觸發映像發布流程。

<!-- 下方兩段英文由本版 Next.js 自動維護，專案指引請寫在此行之前。 -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
