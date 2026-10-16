import { withAuditTransaction } from "@/lib/audit"

const BATCH_SIZE = 1000

interface RetentionState {
  locked: boolean
  auditCutoff: Date
  errorCutoff: Date
}

export async function purgeExpiredLogs() {
  return withAuditTransaction(
    async (tx, audit) => {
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
      if (!state.locked) return summary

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
      // 清理摘要與刪除同一交易：摘要寫不進去時該批刪除會一起回滾。
      if (summary.auditDeleted || summary.errorDeleted) {
        await audit({
          eventType: "log_retention_cleanup",
          actorEmail: "system:log-retention",
          target: {
            auditDeleted: summary.auditDeleted,
            errorDeleted: summary.errorDeleted,
            auditCutoff: summary.auditCutoff,
            errorCutoff: summary.errorCutoff,
            batchSize: BATCH_SIZE
          }
        })
      }
      return summary
    },
    { maxWaitMs: 5000, timeoutMs: 30000 }
  )
}
