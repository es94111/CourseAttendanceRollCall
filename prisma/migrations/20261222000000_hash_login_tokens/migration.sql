-- 登入 token 不再以明文保存（M8）。
-- 刪除所有登入 session，每個人需重新登入一次。不把舊 token 換算成雜湊保留：
-- 舊備份裡的明文 token 對應的 session 會因此繼續有效。
DELETE FROM "sessions";

-- Google 回傳的 token 沒有任何程式讀取，新版也不再寫入，清空既有的值。
UPDATE "accounts"
SET "access_token" = NULL, "refresh_token" = NULL, "id_token" = NULL
WHERE "access_token" IS NOT NULL OR "refresh_token" IS NOT NULL OR "id_token" IS NOT NULL;
