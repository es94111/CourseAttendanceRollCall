CREATE TYPE "RagicSyncStatus" AS ENUM ('pending', 'syncing', 'success', 'failed');

ALTER TYPE "AuditEventType" ADD VALUE 'ragic_sync';
ALTER TYPE "AuditEventType" ADD VALUE 'ragic_sync_failed';
ALTER TYPE "AuditEventType" ADD VALUE 'ragic_manual_resync';

CREATE TABLE "ragic_sync_jobs" (
  "id" TEXT NOT NULL,
  "entityType" TEXT NOT NULL DEFAULT 'attendance',
  "externalKey" TEXT NOT NULL,
  "attendanceRecordId" TEXT,
  "sessionId" TEXT NOT NULL,
  "studentId" TEXT NOT NULL,
  "status" "RagicSyncStatus" NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "ragicRecordId" TEXT,
  "lastError" TEXT,
  "lastAttemptAt" TIMESTAMP(3),
  "syncedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ragic_sync_jobs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ragic_sync_jobs_entityType_externalKey_key"
  ON "ragic_sync_jobs"("entityType", "externalKey");
CREATE INDEX "ragic_sync_jobs_status_createdAt_idx"
  ON "ragic_sync_jobs"("status", "createdAt");
CREATE INDEX "ragic_sync_jobs_sessionId_status_idx"
  ON "ragic_sync_jobs"("sessionId", "status");
CREATE INDEX "ragic_sync_jobs_studentId_status_idx"
  ON "ragic_sync_jobs"("studentId", "status");

ALTER TABLE "ragic_sync_jobs"
  ADD CONSTRAINT "ragic_sync_jobs_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "attendance_sessions"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ragic_sync_jobs"
  ADD CONSTRAINT "ragic_sync_jobs_studentId_fkey"
  FOREIGN KEY ("studentId") REFERENCES "students"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ragic_sync_jobs"
  ADD CONSTRAINT "ragic_sync_jobs_attendanceRecordId_fkey"
  FOREIGN KEY ("attendanceRecordId") REFERENCES "attendance_records"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
