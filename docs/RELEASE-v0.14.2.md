# Release v0.14.2 — 登入 token 不再以原文保存、套件安全更新

- 基底：main `a6336af` → 本版分支 `release/v0.14.2`
- 內容：v0.14.1 之後的 PR #31、#33、#34，以及本版的 #35、#36。

## 改動

1. **資料庫不再保存可直接使用的登入 token（M8）**：`sessions.sessionToken` 只存 SHA-256，原文只在使用者的 HttpOnly cookie；Google 的 access／refresh／id token 不再寫入。不需要新增環境變數。
2. **`/api/auth/session` 只回傳必要欄位**：使用者 id、角色、姓名、Email、頭像與到期時間。先前會連同 `sessionToken` 一起回傳，頁面上的 JavaScript 讀得到。
3. **修正 v0.14.1 的寬限期 migration**：原本改錯資料表，無法套用（PR #31）。
4. **套件與映像更新**：Next.js 16.5.3、Node.js 26.15.1（皆含官方安全修補）、間接套件、PostgreSQL 18.7 映像、gitleaks 8.30.1。
5. **CI**：同一個提交不再重複執行；發布映像拆成獨立工作並集中權限（PR #34）。

## 部署前必做

1. **避開上課時間。** migration `20261222000000_hash_login_tokens` 會刪除所有登入 session，每個人需重新登入一次，並清空既有 Google token；這兩項資料無法復原。
2. 先跑 migration。`v0.14.2` 會在啟動時自動執行；分離部署時先執行 `v0.14.2-migrator`，再啟動 `v0.14.2-web`。
3. 若資料庫曾跑過 v0.14.1 而留下失敗的 migration 紀錄（P3009），先執行 `prisma migrate resolve --rolled-back 20261213010000_grace_period_default_5`，再重新遷移。
4. 其餘條件與 v0.14.1 相同，見 [v0.14.1 發版說明](./RELEASE-v0.14.1.md)。

## 退回舊版

可退回 `main` 的 `a6336af` 映像（`sha-a6336af`），使用者需再登入一次，登入 token 會恢復以原文保存。Docker Hub 沒有 `v0.14.0` 與 `v0.14.1` 的映像。

## 已知限制

見 `docs/security-known-limitations.md`。
