import type { AuditLog, Prisma } from "@prisma/client"
import { auditLogger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import type { AuditEventType } from "@/types"

export interface AuditInput {
  /**
   * 選填：由呼叫端預先決定的紀錄 id。用於同一筆事件可能經由不同途徑寫入（即時寫入
   * 失敗後改由暫存佇列補寫）的情況，確保最後只會有一筆紀錄。
   */
  id?: string
  eventType: AuditEventType
  actorId?: string | null
  actorEmail: string
  target: unknown
  oldValue?: unknown
  newValue?: unknown
  reason?: string | null
  ipAddress?: string | null
  userAgent?: string | null
}

export type AuditRecord = AuditLog

/** 交易用戶端與一般用戶端皆可寫入稽核，讓異動與稽核能共用同一筆交易。 */
export type AuditDbClient = Prisma.TransactionClient

/** 在交易內寫入稽核紀錄；同一交易可寫入多筆。 */
export type AuditRecorder = (input: AuditInput) => Promise<AuditRecord>

export interface AuditWriteOptions {
  maxAttempts?: number
  baseDelayMs?: number
}

export interface AuditTransactionOptions extends AuditWriteOptions {
  maxWaitMs?: number
  timeoutMs?: number
  isolationLevel?: Prisma.TransactionIsolationLevel
}

const DEFAULT_MAX_ATTEMPTS = 3
const DEFAULT_BASE_DELAY_MS = 50
const MAX_BACKOFF_MS = 1_000
const DEFAULT_MAX_WAIT_MS = 5_000
const DEFAULT_TIMEOUT_MS = 15_000

/**
 * 只有保證已回滾的失敗才適合重跑整個交易——寫入衝突與死結由資料庫判定失敗，
 * 不會留下部分異動。連線中斷可能發生在提交之後，重跑會造成重複異動，因此不重試。
 */
const RETRYABLE_TRANSACTION_CODES = new Set(["P2034", "40001", "40P01"])

const RETRYABLE_CODES = new Set([
  "P1001", // 無法連線資料庫
  "P1002", // 連線逾時
  "P1008", // 操作逾時
  "P1017", // 連線被伺服器關閉
  "P2024", // 連線池逾時
  "P2034", // 寫入衝突或死結
  "P6004", // 查詢逾時
  "08000",
  "08001",
  "08003",
  "08004",
  "08006", // connection_exception 系列
  "40001", // serialization_failure
  "40P01", // deadlock_detected
  "53300", // too_many_connections
  "57P01",
  "57P02",
  "57P03" // 伺服器關閉或恢復中
])

const RETRYABLE_MESSAGE =
  /(ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|ENOTFOUND|socket hang up|Connection terminated|Connection closed|server has closed the connection|Timed out fetching a new connection|terminating connection due to administrator command)/i

/** 稽核紀錄無法保存時拋出，呼叫端應讓該筆異動失敗，而不是在沒有紀錄的情況下繼續。 */
export class AuditWriteError extends Error {
  readonly attempts: number

  constructor(message: string, options: { attempts: number; cause?: unknown }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = "AuditWriteError"
    this.attempts = options.attempts
  }
}

function errorCode(cause: unknown): string | null {
  if (typeof cause !== "object" || cause === null) return null
  const code = (cause as { code?: unknown }).code
  return typeof code === "string" ? code : null
}

function errorSummary(cause: unknown) {
  if (cause instanceof Error) {
    return { name: cause.name, message: cause.message, code: errorCode(cause) }
  }
  return { message: String(cause), code: errorCode(cause) }
}

export function isRetryableAuditFailure(cause: unknown) {
  const code = errorCode(cause)
  if (code && RETRYABLE_CODES.has(code)) return true
  return cause instanceof Error && RETRYABLE_MESSAGE.test(cause.message)
}

function toCreateData(input: AuditInput) {
  return {
    ...(input.id ? { id: input.id } : {}),
    eventType: input.eventType,
    actorId: input.actorId ?? null,
    actorEmail: input.actorEmail,
    target: input.target as Prisma.InputJsonValue,
    oldValue: input.oldValue === undefined ? undefined : (input.oldValue as Prisma.InputJsonValue),
    newValue: input.newValue === undefined ? undefined : (input.newValue as Prisma.InputJsonValue),
    reason: input.reason ?? null,
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function backoffDelay(baseDelayMs: number, attempt: number) {
  const ceiling = Math.min(baseDelayMs * 4 ** (attempt - 1), MAX_BACKOFF_MS)
  return Math.round(ceiling * (0.5 + Math.random() * 0.5))
}

function auditFileFailure(cause: unknown) {
  // 稽核檔案只是副本：資料庫已保存即算成功，檔案寫入失敗只通報，不影響已完成的異動。
  console.error("[audit] failed to write audit log file entry", errorSummary(cause))
}

function writeAuditFileEntries(records: AuditRecord[]) {
  for (const record of records) {
    try {
      auditLogger.info("audit", record)
    } catch (cause) {
      auditFileFailure(cause)
    }
  }
}

function resolveAttempts(options: AuditWriteOptions) {
  const attempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
  return Number.isFinite(attempts) && attempts >= 1 ? Math.floor(attempts) : DEFAULT_MAX_ATTEMPTS
}

/**
 * 寫入稽核紀錄，並在資料庫確認寫入後才寫入稽核檔案。
 * 失敗時拋出 AuditWriteError（fail closed），呼叫端不可略過。
 */
export async function writeAuditLog(
  input: AuditInput,
  options: AuditWriteOptions = {}
): Promise<AuditRecord> {
  const maxAttempts = resolveAttempts(options)
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  let lastCause: unknown

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const record = await prisma.auditLog.create({ data: toCreateData(input) })
      writeAuditFileEntries([record])
      return record
    } catch (cause) {
      lastCause = cause
      if (attempt === maxAttempts || !isRetryableAuditFailure(cause)) break
      await sleep(backoffDelay(baseDelayMs, attempt))
    }
  }

  throw new AuditWriteError(`稽核紀錄寫入失敗（已嘗試 ${maxAttempts} 次）`, {
    attempts: maxAttempts,
    cause: lastCause
  })
}

/**
 * 供系統事件（已提交的異動或外部副作用）使用：重試後仍失敗時留下明確告警並回傳 null，
 * 不讓稽核失敗阻斷已完成的工作，也不會靜默遺失。
 */
export async function writeAuditLogBestEffort(
  input: AuditInput,
  options: AuditWriteOptions = {}
): Promise<AuditRecord | null> {
  try {
    return await writeAuditLog(input, options)
  } catch (cause) {
    const attempts = cause instanceof AuditWriteError ? cause.attempts : resolveAttempts(options)
    auditLogger.error("audit_write_lost", {
      eventType: input.eventType,
      actorEmail: input.actorEmail,
      attempts,
      error: errorSummary(cause instanceof AuditWriteError ? cause.cause : cause)
    })
    return null
  }
}

/**
 * 在同一個交易內完成業務異動與稽核紀錄：稽核寫入失敗時整筆異動回滾，
 * 因此不會出現「已生效但沒有稽核」或「稽核存在但異動被回滾」的情況。
 */
export async function withAuditTransaction<T>(
  run: (tx: Prisma.TransactionClient, audit: AuditRecorder) => Promise<T>,
  options: AuditTransactionOptions = {}
): Promise<T> {
  const maxAttempts = resolveAttempts(options)
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
  let lastCause: unknown

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const pending: AuditRecord[] = []
    try {
      const result = await prisma.$transaction(
        async (tx) => {
          const audit: AuditRecorder = async (input) => {
            const record = await tx.auditLog.create({ data: toCreateData(input) })
            pending.push(record)
            return record
          }
          return run(tx, audit)
        },
        {
          maxWait: options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS,
          timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          isolationLevel: options.isolationLevel
        }
      )
      writeAuditFileEntries(pending)
      return result
    } catch (cause) {
      lastCause = cause
      const code = errorCode(cause)
      const conflict = code !== null && RETRYABLE_TRANSACTION_CODES.has(code)
      if (attempt === maxAttempts || !conflict) break
      await sleep(backoffDelay(baseDelayMs, attempt))
    }
  }

  throw lastCause
}
