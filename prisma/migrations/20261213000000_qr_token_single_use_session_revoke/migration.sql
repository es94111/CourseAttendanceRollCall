-- QR token 單次使用認領紀錄（H2）與管理員撤銷 session 稽核事件（M1）。
ALTER TYPE "AuditEventType" ADD VALUE 'session_revoke';

CREATE TABLE "qr_token_uses" (
  "tokenHash" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "qr_token_uses_pkey" PRIMARY KEY ("tokenHash")
);

CREATE INDEX "qr_token_uses_sessionId_idx" ON "qr_token_uses"("sessionId");
CREATE INDEX "qr_token_uses_usedAt_idx" ON "qr_token_uses"("usedAt");
