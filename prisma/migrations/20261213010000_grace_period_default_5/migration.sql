-- QR 寬限期預設值 60 秒 → 5 秒（v0.14.1）。只改欄位預設值，不改既有
-- 場次已存的 gracePeriodSeconds；實際可用時間改為有效秒數（預設 15 秒）
-- ＋寬限 5 秒，約 20 秒。
ALTER TABLE "attendance_sessions" ALTER COLUMN "gracePeriodSeconds" SET DEFAULT 5;
