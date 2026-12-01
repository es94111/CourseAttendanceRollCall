-- 稽核紀錄補上請求來源欄位，與 ErrorEvent 一致，讓管理異動也能追溯來源 IP 與裝置。
ALTER TABLE "audit_logs" ADD COLUMN "ipAddress" TEXT;
ALTER TABLE "audit_logs" ADD COLUMN "userAgent" TEXT;
