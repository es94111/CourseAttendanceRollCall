-- 細粒度權限系統：新增 user（一般使用者）角色、管理員變更個別權限的稽核事件、
-- 每位使用者的權限覆寫表與課程存取限制清單。
ALTER TYPE "UserRole" ADD VALUE 'user';

ALTER TYPE "AuditEventType" ADD VALUE 'user_permissions_update';

CREATE TABLE "user_permissions" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "allowed" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "user_permissions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_permissions_userId_key_key"
  ON "user_permissions"("userId", "key");
CREATE INDEX "user_permissions_userId_idx"
  ON "user_permissions"("userId");

ALTER TABLE "user_permissions"
  ADD CONSTRAINT "user_permissions_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "course_access" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "courseId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "course_access_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "course_access_userId_courseId_key"
  ON "course_access"("userId", "courseId");
CREATE INDEX "course_access_userId_idx"
  ON "course_access"("userId");
CREATE INDEX "course_access_courseId_idx"
  ON "course_access"("courseId");

ALTER TABLE "course_access"
  ADD CONSTRAINT "course_access_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "course_access"
  ADD CONSTRAINT "course_access_courseId_fkey"
  FOREIGN KEY ("courseId") REFERENCES "courses"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- 受限狀態獨立保存（見 schema 註解）：既有列的使用者回填為受限。
ALTER TABLE "users" ADD COLUMN "courseAccessRestricted" BOOLEAN NOT NULL DEFAULT false;
UPDATE "users" SET "courseAccessRestricted" = true
WHERE "id" IN (SELECT DISTINCT "userId" FROM "course_access");
