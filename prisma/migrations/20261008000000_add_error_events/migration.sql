-- CreateEnum
CREATE TYPE "ErrorSeverity" AS ENUM ('info', 'warning', 'error', 'critical');

-- CreateEnum
CREATE TYPE "ErrorEventCode" AS ENUM ('VALIDATION_ERROR', 'UNSUPPORTED_MEDIA_TYPE', 'PAYLOAD_TOO_LARGE', 'AUTH_REQUIRED', 'FORBIDDEN', 'ORIGIN_UNTRUSTED', 'CONNECTION_BLOCKED', 'ACCOUNT_MISMATCH', 'DOMAIN_NOT_ALLOWED', 'TURNSTILE_FAILED', 'SESSION_NOT_FOUND', 'SESSION_CLOSED', 'TOKEN_INVALID', 'GOOGLE_EMAIL_MISSING', 'STUDENT_NOT_LINKED', 'STUDENT_ACCOUNT_MISMATCH', 'STUDENT_ALREADY_BOUND', 'NOT_ENROLLED', 'IP_SHARE_LIMIT_EXCEEDED', 'NOT_FOUND', 'CONFLICT', 'RATE_LIMITED', 'INTERNAL_ERROR');

-- CreateTable
CREATE TABLE "error_events" (
    "id" TEXT NOT NULL,
    "code" "ErrorEventCode" NOT NULL,
    "severity" "ErrorSeverity" NOT NULL DEFAULT 'error',
    "httpStatus" INTEGER NOT NULL,
    "message" TEXT NOT NULL,
    "path" TEXT,
    "method" TEXT,
    "courseId" TEXT,
    "sessionId" TEXT,
    "studentId" TEXT,
    "userId" TEXT,
    "userEmail" TEXT,
    "ipAddress" TEXT,
    "ipCountry" TEXT,
    "userAgent" TEXT,
    "context" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "error_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "error_events_code_createdAt_idx" ON "error_events"("code", "createdAt");

-- CreateIndex
CREATE INDEX "error_events_severity_createdAt_idx" ON "error_events"("severity", "createdAt");

-- CreateIndex
CREATE INDEX "error_events_sessionId_createdAt_idx" ON "error_events"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "error_events_studentId_createdAt_idx" ON "error_events"("studentId", "createdAt");

-- CreateIndex
CREATE INDEX "error_events_createdAt_idx" ON "error_events"("createdAt");
