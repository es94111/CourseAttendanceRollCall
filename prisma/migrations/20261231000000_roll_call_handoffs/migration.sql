-- CreateTable
CREATE TABLE "roll_call_handoffs" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "issuerId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "sessionId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "autoExpireMinutes" INTEGER NOT NULL,
    "qrCodeValiditySeconds" INTEGER NOT NULL,
    "gracePeriodSeconds" INTEGER NOT NULL,

    CONSTRAINT "roll_call_handoffs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "roll_call_handoffs_courseId_key" ON "roll_call_handoffs"("courseId");

-- CreateIndex
CREATE UNIQUE INDEX "roll_call_handoffs_sessionId_key" ON "roll_call_handoffs"("sessionId");

-- CreateIndex
CREATE INDEX "roll_call_handoffs_recipientId_expiresAt_idx" ON "roll_call_handoffs"("recipientId", "expiresAt");

-- AddForeignKey
ALTER TABLE "roll_call_handoffs" ADD CONSTRAINT "roll_call_handoffs_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roll_call_handoffs" ADD CONSTRAINT "roll_call_handoffs_issuerId_fkey" FOREIGN KEY ("issuerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roll_call_handoffs" ADD CONSTRAINT "roll_call_handoffs_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roll_call_handoffs" ADD CONSTRAINT "roll_call_handoffs_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "attendance_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
