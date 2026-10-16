import { auditLogger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"

const BATCH_SIZE = 1000

interface RetentionState {
  locked: boolean
  auditCutoff: Date
  errorCutoff: Date
}

export async function purgeExpiredLogs() {
  const { summary, audit } = await prisma.$transaction(
    async (tx) => {
      const [state] = await tx.$queryRaw<RetentionState[]>`
        SELECT pg_try_advisory_xact_lock(71348921) AS locked,
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '2 years' AS "auditCutoff",
          (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '90 days' AS "errorCutoff"
      `
      const summary = {
        skipped: !state.locked,
        auditDeleted: 0,
        errorDeleted: 0,
        auditCutoff: state.auditCutoff.toISOString(),
        errorCutoff: state.errorCutoff.toISOString(),
        batchSize: BATCH_SIZE
      }
      if (!state.locked) return { summary, audit: null }

      summary.auditDeleted = await tx.$executeRaw`
        WITH expired AS (
          SELECT "id" FROM "audit_logs"
          WHERE "createdAt" <= ${state.auditCutoff}
          ORDER BY "createdAt", "id"
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM "audit_logs" WHERE "id" IN (SELECT "id" FROM expired)
      `
      summary.errorDeleted = await tx.$executeRaw`
        WITH expired AS (
          SELECT "id" FROM "error_events"
          WHERE "createdAt" <= ${state.errorCutoff}
          ORDER BY "createdAt", "id"
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM "error_events" WHERE "id" IN (SELECT "id" FROM expired)
      `
      const audit =
        summary.auditDeleted || summary.errorDeleted
          ? await tx.auditLog.create({
              data: {
                eventType: "log_retention_cleanup",
                actorEmail: "system:log-retention",
                target: {
                  auditDeleted: summary.auditDeleted,
                  errorDeleted: summary.errorDeleted,
                  auditCutoff: summary.auditCutoff,
                  errorCutoff: summary.errorCutoff,
                  batchSize: BATCH_SIZE
                }
              }
            })
          : null
      return { summary, audit }
    },
    { maxWait: 5000, timeout: 30000 }
  )
  if (audit) auditLogger.info("audit", audit)
  return summary
}
