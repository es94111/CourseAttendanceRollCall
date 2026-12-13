import { withAuditTransaction } from "@/lib/audit"
import { auditLogger, logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { purgeExpiredQrTokenUses } from "@/lib/qr-token-use"
import {
  purgeExpiredTurnstileVerifications,
  type TurnstileVerificationClient
} from "@/lib/turnstile-verification"

const BATCH_SIZE = 1000

interface RetentionState {
  locked: boolean
  auditCutoff: Date
  errorCutoff: Date
}

export async function purgeExpiredLogs() {
  const summary = await withAuditTransaction(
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
  // 被刪稽核紀錄的逐筆檔案副本在寫入時已同步落地；交易提交後再補一行批次索引到
  // 稽核檔案，之後即使 DB 列已刪除，仍可依分界時間回溯該批的刪除規模。
  // 刻意在提交後才寫：避免索引行描述一筆最終回滾的批次。
  if (summary.auditDeleted > 0) {
    auditLogger.info("audit_retention_archive", {
      auditDeleted: summary.auditDeleted,
      errorDeleted: summary.errorDeleted,
      auditCutoff: summary.auditCutoff,
      errorCutoff: summary.errorCutoff,
      batchSize: summary.batchSize
    })
  }
  // QR token 認領指紋只保留 1 天：清理失敗不影響本批清理結果（best-effort）。
  await purgeExpiredQrTokenUses().catch(() => undefined)
  // 過期 Turnstile 紀錄（A Low-4）：簽發時順手清理只是輔助，每日排程
  // 才是主力——之前文件寫「每日排程清除」，實際上排程沒清這張表，
  // 在此補上，文件說法與實作一致。清理筆數放進回傳摘要（A L2），
  // 清理失敗記一筆警告日誌，不再靜默吞掉；失敗不影響本批清理結果。
  let turnstileDeleted = 0
  let turnstileCleanupFailed = false
  try {
    const purged = await purgeExpiredTurnstileVerifications(
      prisma as unknown as TurnstileVerificationClient
    )
    turnstileDeleted = purged.verificationDeleted + purged.widgetTokenDeleted
  } catch (cause) {
    turnstileCleanupFailed = true
    logger.warn("turnstile_expired_cleanup_failed", {
      error: cause instanceof Error ? cause.message : String(cause)
    })
  }
  return { ...summary, turnstileDeleted, turnstileCleanupFailed }
}
