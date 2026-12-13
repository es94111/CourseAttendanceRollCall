-- QR token 認領改為每人單次使用（v0.14.1）：主鍵由 tokenHash 改為
-- (tokenHash, userId)。v0.14.0 的全域單次認領讓大班共用 QR 每輪只放行
-- 1 人；改為複合主鍵後，不同帳號用同一串 token 各自第一次提交都成功，
-- 同一帳號重送同一 token 才算重複。既有認領紀錄極少（v0.14.0 才剛發版、
-- 保留期只有 1 天），直接改主鍵即可，不需資料搬移。
ALTER TABLE "qr_token_uses" DROP CONSTRAINT "qr_token_uses_pkey", ADD CONSTRAINT "qr_token_uses_pkey" PRIMARY KEY ("tokenHash", "userId");
