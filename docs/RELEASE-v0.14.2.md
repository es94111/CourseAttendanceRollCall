# Release v0.14.2 — 登入 token 不再以原文保存、套件安全更新

- 基底：main `a6336af` → 本版分支 `release/v0.14.2`
- 內容：v0.14.1 之後的 PR #31、#33、#34，以及本版的 #35、#36。
- 測試：vitest 677 passed、0 failed（含 31 項真實 PostgreSQL 整合測試）；`tsc`、`biome`、`npm run build` 皆通過。

## 改動

1. **資料庫不再保存可直接使用的登入 token（M8）**：`sessions.sessionToken` 只存 SHA-256，原文只在使用者的 HttpOnly cookie；Google 的 access／refresh／id token 不再寫入。不需要新增環境變數。
2. **`/api/auth/session` 只回傳必要欄位**：使用者 id、角色、姓名、Email、頭像與到期時間。先前會連同 `sessionToken` 一起回傳，頁面上的 JavaScript 讀得到。
3. **修正 v0.14.1 的寬限期 migration**：原本改錯資料表，無法套用（PR #31）。
4. **學生搜尋修正**：在課程頁加入既有學生時，單獨輸入 `%` 不再列出所有未選課學生，`_` 也不再被當成萬用字元（PR #31）。
5. **套件與映像更新**：Next.js 16.5.3、Node.js 26.15.1（皆含官方安全修補）、間接套件、PostgreSQL 18.7 映像、gitleaks 8.30.1。
6. **CI**：PR 分支的提交不再重複執行；發布映像拆成獨立工作並集中權限（PR #34）。

## 部署前必做

1. **避開上課時間。** migration `20261222000000_hash_login_tokens` 會刪除所有登入 session，每個人需重新登入一次，並清空既有 Google token；這兩項資料無法復原。
2. 若資料庫曾跑過 v0.14.1 而留下失敗的 migration 紀錄（P3009），要先標記為已退回，否則下一步會失敗。映像內沒有 shell，請先在終端機設定 `DATABASE_URL`，再執行下列指令；資料庫在 Docker Compose 內時，另加 `--network <Compose 網路名稱>`。沒有這筆失敗紀錄就略過。

   ```bash
   docker run --rm -e DATABASE_URL es94111/courseattendancerollcall:v0.14.2-migrator \
     node node_modules/prisma/build/index.js migrate resolve \
     --rolled-back 20261213010000_grace_period_default_5
   ```

3. 執行 migration。`v0.14.2` 會在啟動時自動執行；分離部署時先執行 `v0.14.2-migrator`，再啟動 `v0.14.2-web`。
4. 舊版停止後執行一次下列 SQL。migration 執行時舊版可能仍在服務，這段期間首次登入的人仍會寫入 Google token；同一期間登入的人需要再登入一次。

   ```sql
   UPDATE accounts SET access_token = NULL, refresh_token = NULL, id_token = NULL;
   ```

5. 其餘條件與 v0.14.1 相同，見 [v0.14.1 發版說明](./RELEASE-v0.14.1.md)。從 v0.13.x 或更早版本升級時，另需符合 [v0.14.0 的部署條件](./RELEASE-v0.14.0.md)，包含設定 Turnstile 與兩把不同的密鑰，否則服務無法啟動或無法登入。

## 退回舊版

可退回 `main` 的 `a6336af` 映像（`sha-a6336af`）。Docker Hub 沒有 `v0.14.0` 與 `v0.14.1` 的映像。

1. 停止 v0.14.2，啟動舊版前先執行 `DELETE FROM sessions;`。舊版直接拿資料庫的值比對 cookie，保留下來的雜湊值會變成可用的登入 token。
2. 使用者需再登入一次。舊版會恢復以原文保存登入 token。
3. 之後再升級時，migration 不會重跑，請在舊版停止後執行 `DELETE FROM sessions;` 與上一節的 `UPDATE`。

## 已知限制

見 `docs/security-known-limitations.md`。
