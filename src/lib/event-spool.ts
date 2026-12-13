import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Prisma } from "@prisma/client"
import { auditLogger, logger, redactFreeText } from "@/lib/logger"
import { prisma } from "@/lib/prisma"

// 事件暫存佇列：錯誤事件與連線封鎖稽核「每一筆都要保存」，但不能讓尖峰流量
// （尤其是未登入就能觸發的請求）變成等量的資料庫寫入。
//
// 做法是把「保存」和「寫入資料庫」拆開：
// 1. 超出即時寫入額度的事件，先同步附加到本機的暫存檔（一行一筆 JSON）。這一步不
//    碰資料庫，成本固定，事件在回應送出前就已經落地。
// 2. 背景排程每秒把暫存檔分批寫入資料庫，每秒最多 MAX_BATCHES_PER_TICK 批、每批
//    BATCH_ROWS 筆。資料庫看到的是固定節奏的批次寫入，不是與請求數等量的單筆寫入。
//
// 可靠性：
// - 每筆事件在進入暫存檔時就決定好 id；寫入資料庫時使用 skipDuplicates，因此同一個
//   檔案被重複處理（程序在寫入後、刪檔前中斷）也不會產生重複紀錄。
// - 兩張紀錄表的 createdAt 一律由資料庫在寫入當下決定（log_retention_protection 的
//   trigger 會覆寫呼叫端給的時間，避免有人回填日期繞過保留期限）。這條規則維持不變；
//   分批寫入的事件另外把實際發生時間記在 occurredAt（錯誤事件放在 context、封鎖稽核
//   放在 target），管理員看得到事件真正發生的時間。
// - 暫存檔寫入成功後才刪除；資料庫暫時無法寫入時檔案保留，之後自動重試。
// - 整批因資料格式或欄位驗證失敗時改為逐筆寫入。確認無法保存的紀錄另存為
//   .rejected.jsonl 並記錄到應用程式日誌，其餘照常寫入。寫入服務異常或原因未明時，
//   整批保留並退避重試。
// - 寫入前先移除 PostgreSQL 無法保存的字元（NUL 與落單的 surrogate），這類輸入可由
//   請求內容控制，不應該讓事件無法保存。
// - 程序重啟後會接手上一個程序留下的檔案。前提是暫存目錄位於會保留的磁碟
//   （預設為 logs/spool，請與 logs 一樣掛載 Volume）；容器檔案系統若每次部署都重建，
//   尚未寫入資料庫的事件會隨容器消失。
// - 事件只附加到檔案、不逐筆 fsync：程序當掉不會遺失，但主機斷電可能遺失最後一秒
//   內尚未落盤的事件。
//
// 這裡設有總量上限（見 MAX_SPOOL_FILES / MAX_SPOOL_BYTES）：持續的洪水流量
// 會讓暫存檔無限成長、拖垮磁碟，因此超額事件直接丟棄（fail-closed：
// enqueue 回傳 "full"，呼叫端不得再改走即時寫入，否則上限形同虛設），
// 每分鐘只留一行檔案日誌。流量本身的節流仍應放在應用程式之前
//（例如 Cloudflare 的速率限制）；上限是磁碟的最後防線，不是節流手段。

export type SpoolQueue = "error-event" | "block-audit"

/** 寫入 ErrorEvent 資料表的一列；id 與 occurredAt（ISO 時間）在事件發生時決定。 */
export interface SpooledErrorEvent {
  id: string
  occurredAt: string
  code: string
  severity: string
  httpStatus: number
  message: string
  path: string | null
  method: string | null
  courseId: string | null
  sessionId: string | null
  studentId: string | null
  userId: string | null
  userEmail: string | null
  ipAddress: string | null
  ipCountry: string | null
  userAgent: string | null
  context?: unknown
}

/** 寫入 AuditLog 資料表的一列；id 與 occurredAt（ISO 時間）在事件發生時決定。 */
export interface SpooledAuditLog {
  id: string
  occurredAt: string
  eventType: string
  actorId: string | null
  actorEmail: string
  target: unknown
  reason: string | null
  ipAddress: string | null
  userAgent: string | null
}

interface SpoolRowByQueue {
  "error-event": SpooledErrorEvent
  "block-audit": SpooledAuditLog
}

const QUEUES: SpoolQueue[] = ["error-event", "block-audit"]

/** 每批寫入資料庫的筆數，也是單一暫存檔的筆數上限。 */
export const BATCH_ROWS = 200
/** 每次排程最多寫入的批數：寫入速度上限為 BATCH_ROWS × MAX_BATCHES_PER_TICK 筆／秒。 */
export const MAX_BATCHES_PER_TICK = 5
const FLUSH_INTERVAL_MS = 1_000
const MAX_RETRY_DELAY_MS = 30_000
// 其他程序留下的未封存檔案：超過這段時間沒有變動就視為該程序已結束，由目前程序接手。
// 運作中的程序每秒都會封存自己的檔案，不會留下這麼舊的未封存檔。
const ORPHAN_AFTER_MS = 60_000
const BACKLOG_WARN_FILES = 100
const NOTICE_INTERVAL_MS = 60_000
/** 暫存檔總量上限（M4）：檔案數或總位元組任一超標即丟棄新事件。 */
export const MAX_SPOOL_FILES = 500
export const MAX_SPOOL_BYTES = 100 * 1024 * 1024
/** 隔離檔（.rejected.jsonl）保留期限：資料庫拒收的事件保留 30 天供管理員檢查，逾期清理。 */
export const REJECTED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const SPOOL_CAP_CHECK_INTERVAL_MS = 1_000

const OPEN_SUFFIX = ".open.jsonl"
const READY_SUFFIX = ".ready.jsonl"
/** 資料庫拒收的個別事件；不會再自動重試，保留給管理員檢查。 */
const REJECTED_SUFFIX = ".rejected.jsonl"

interface OpenFile {
  fd: number
  filePath: string
  rows: number
  /** 寫入不完整的檔尾位元組數。下次附加或封存前須先回復。 */
  partialBytes: number
}

interface SpoolState {
  instanceId: string
  sequence: number
  open: Partial<Record<SpoolQueue, OpenFile>>
  timer: ReturnType<typeof setTimeout> | null
  running: Promise<void> | null
  flushAgain: boolean
  failures: number
  /** 資料庫寫入失敗後的退避期限；在此之前只封存檔案，不再嘗試寫入。 */
  retryAt: number
  lastNoticeAt: Record<string, number>
  shutdownRegistered: boolean
  /** 總量上限檢查的快取：避免每次 enqueue 都掃描目錄。 */
  capCheckAt: number
  capFull: boolean
}

declare global {
  var __rollcallEventSpool: SpoolState | undefined
}

// 以 globalThis 保存狀態：開發模式的模組熱重載不會產生第二組檔案控制代碼與排程。
function state(): SpoolState {
  globalThis.__rollcallEventSpool ??= {
    instanceId: `${process.pid}-${randomUUID().slice(0, 8)}`,
    sequence: 0,
    open: {},
    timer: null,
    running: null,
    flushAgain: false,
    failures: 0,
    retryAt: 0,
    lastNoticeAt: {},
    shutdownRegistered: false,
    capCheckAt: 0,
    capFull: false
  }
  return globalThis.__rollcallEventSpool
}

/** 暫存目錄目前的檔案數與總位元組（僅計算本佇列的檔案）。 */
export function spoolUsage(): { files: number; bytes: number } {
  let files = 0
  let bytes = 0
  let names: string[]
  try {
    names = fs.readdirSync(eventSpoolDirectory())
  } catch {
    return { files, bytes }
  }
  for (const name of names) {
    if (!parseQueue(name)) continue
    try {
      bytes += fs.statSync(path.join(eventSpoolDirectory(), name)).size
      files += 1
    } catch {
      // 檔案在統計途中被排程刪掉：忽略。
    }
  }
  return { files, bytes }
}

/** 總量是否超標（1 秒快取，避免洪水期間每次寫入都掃描目錄）。 */
export function isSpoolFull(now = Date.now()): boolean {
  const current = state()
  if (now - current.capCheckAt < SPOOL_CAP_CHECK_INTERVAL_MS) return current.capFull
  current.capCheckAt = now
  const usage = spoolUsage()
  current.capFull = usage.files >= MAX_SPOOL_FILES || usage.bytes >= MAX_SPOOL_BYTES
  return current.capFull
}

/**
 * 清理超過保留期的隔離檔（.rejected.jsonl）。由排程每輪呼叫；僅供測試時
 * 可傳入 now 模擬逾期。回傳刪除的檔案數。
 */
export function cleanupRejectedFiles(now = Date.now()): number {
  let deleted = 0
  let names: string[]
  try {
    names = fs.readdirSync(eventSpoolDirectory())
  } catch {
    return 0
  }
  for (const name of names) {
    if (!name.endsWith(REJECTED_SUFFIX) || !parseQueue(name)) continue
    const filePath = path.join(eventSpoolDirectory(), name)
    try {
      if (now - fs.statSync(filePath).mtimeMs > REJECTED_RETENTION_MS) {
        fs.rmSync(filePath, { force: true })
        deleted += 1
      }
    } catch {
      // 檔案已消失或無法刪除：留待下一輪。
    }
  }
  if (deleted > 0) {
    logger.warn("event_spool_rejected_expired", { deletedFiles: deleted })
  }
  return deleted
}

export function eventSpoolDirectory() {
  return path.resolve(process.env.EVENT_SPOOL_DIR || path.join("logs", "spool"))
}

/** 產生事件的 id 與發生時間；即時寫入與暫存寫入共用，重試時才不會變成另一筆紀錄。 */
export function newEventIdentity() {
  return { id: randomUUID(), occurredAt: new Date().toISOString() }
}

// PostgreSQL 的 text 與 jsonb 都無法保存 NUL（U+0000）；jsonb 也拒收落單的 surrogate。
// 兩者都換成 U+FFFD，讓管理員看得出原本有無法顯示的字元。
const NUL = String.fromCharCode(0)
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

function stripUnstorable(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replaceAll(NUL, "�").replace(LONE_SURROGATE, "�")
  }
  if (Array.isArray(value)) return value.map(stripUnstorable)
  if (value !== null && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value)
    // 只處理一般物件；Date 等其他物件保持原樣，交給 JSON 序列化。
    if (prototype !== Object.prototype && prototype !== null) return value
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        stripUnstorable(key) as string,
        stripUnstorable(entry)
      ])
    )
  }
  return value
}

/** 移除資料庫無法保存的字元。即時寫入與暫存寫入都要經過，同一筆事件內容才會一致。 */
export function sanitizeForDatabase<T>(value: T): T {
  return stripUnstorable(value) as T
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

function noticeDue(key: string, now = Date.now()) {
  const current = state()
  if (now - (current.lastNoticeAt[key] ?? Number.NEGATIVE_INFINITY) < NOTICE_INTERVAL_MS) {
    return false
  }
  current.lastNoticeAt[key] = now
  return true
}

function openFileFor(queue: SpoolQueue): OpenFile {
  const current = state()
  const existing = current.open[queue]
  if (existing) return existing
  const directory = eventSpoolDirectory()
  fs.mkdirSync(directory, { recursive: true })
  const filePath = path.join(directory, `${queue}.${current.instanceId}${OPEN_SUFFIX}`)
  const opened: OpenFile = { fd: fs.openSync(filePath, "a"), filePath, rows: 0, partialBytes: 0 }
  current.open[queue] = opened
  return opened
}

// Windows 不允許截斷以附加模式開啟的檔案（EPERM）。改以路徑另開可寫入的控制代碼截斷；
// 附加模式之後的寫入仍會接在新的檔尾。
function truncateOpenFile(opened: OpenFile, size: number) {
  try {
    fs.ftruncateSync(opened.fd, size)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EPERM") throw cause
    fs.truncateSync(opened.filePath, size)
  }
}

function rollbackPartialWrite(opened: OpenFile) {
  if (!opened.partialBytes) return
  truncateOpenFile(opened, fs.fstatSync(opened.fd).size - opened.partialBytes)
  opened.partialBytes = 0
}

/** 封存目前程序的未封存檔：關閉後改名為 ready，交給排程寫入資料庫。 */
function sealOpenFile(queue: SpoolQueue) {
  const current = state()
  const opened = current.open[queue]
  if (!opened) return
  rollbackPartialWrite(opened)
  delete current.open[queue]
  // 以檔案實際大小判斷有沒有內容，不依賴記憶體中的計數。
  let size = 0
  try {
    size = fs.fstatSync(opened.fd).size
    fs.closeSync(opened.fd)
  } catch {
    // 控制代碼異常時保守視為有內容，改名後交給排程處理。
    size = 1
  }
  if (size === 0) {
    fs.rmSync(opened.filePath, { force: true })
    return
  }
  current.sequence += 1
  const name = `${queue}.${Date.now()}-${current.instanceId}-${String(current.sequence).padStart(6, "0")}${READY_SUFFIX}`
  fs.renameSync(opened.filePath, path.join(path.dirname(opened.filePath), name))
}

function sealAllOpenFiles() {
  for (const queue of QUEUES) {
    try {
      sealOpenFile(queue)
    } catch (cause) {
      if (noticeDue(`seal_failed|${queue}`)) {
        logger.error("event_spool_seal_failed", { queue, error: errorMessage(cause) })
      }
    }
  }
}

export type SpoolEnqueueStatus = "ok" | "full" | "failed"

/**
 * 把一筆事件附加到暫存檔。同步完成：
 * - "ok"：事件已寫入檔案，之後由排程分批寫入資料庫。
 * - "full"：暫存檔總量已達上限，事件已丟棄——呼叫端不得改走即時寫入，
 *   否則上限形同虛設；只留一行節流後的檔案日誌。
 * - "failed"：暫存檔無法寫入（磁碟已滿、目錄不可寫），呼叫端必須改走
 *   即時寫入，不可當作已保存。
 */
export function enqueueSpooledEventWithStatus<Q extends SpoolQueue>(
  queue: Q,
  row: SpoolRowByQueue[Q]
): SpoolEnqueueStatus {
  if (isSpoolFull()) {
    if (noticeDue("spool_full")) {
      logger.error("event_spool_full", {
        queue,
        directory: eventSpoolDirectory(),
        maxFiles: MAX_SPOOL_FILES,
        maxBytes: MAX_SPOOL_BYTES
      })
    }
    return "full"
  }
  try {
    const opened = openFileFor(queue)
    rollbackPartialWrite(opened)
    const line = Buffer.from(`${JSON.stringify(row)}\n`)
    const written = fs.writeSync(opened.fd, line)
    if (written !== line.byteLength) {
      opened.partialBytes = written
      scheduleFlush(FLUSH_INTERVAL_MS)
      rollbackPartialWrite(opened)
      throw new Error(`incomplete spool write (${written}/${line.byteLength} bytes)`)
    }
    opened.rows += 1
    // 單檔超標時即時重查（B Low-4）：快取還沒到期前，單一檔案可能已
    // 寫入超大事件而超過總位元組上限；下次寫入前先失效快取，立刻重掃。
    try {
      if (fs.fstatSync(opened.fd).size >= MAX_SPOOL_BYTES) state().capCheckAt = 0
    } catch {
      // 檔案狀態讀不到時不影響本次寫入，下次仍依快取判斷。
    }
    if (opened.rows >= BATCH_ROWS) sealOpenFile(queue)
  } catch (cause) {
    if (noticeDue("write_failed")) {
      logger.error("event_spool_write_failed", {
        queue,
        directory: eventSpoolDirectory(),
        error: errorMessage(cause)
      })
    }
    return "failed"
  }
  scheduleFlush(FLUSH_INTERVAL_MS)
  return "ok"
}

/**
 * 把一筆事件附加到暫存檔。同步完成：回傳 true 時事件已寫入檔案，之後由排程分批寫入
 * 資料庫。回傳 false 表示暫存檔無法寫入或總量已滿，呼叫端需區分兩者：
 * 總量已滿時改走即時寫入會繞過上限，應使用 enqueueSpooledEventWithStatus。
 */
export function enqueueSpooledEvent<Q extends SpoolQueue>(
  queue: Q,
  row: SpoolRowByQueue[Q]
): boolean {
  return enqueueSpooledEventWithStatus(queue, row) === "ok"
}

function scheduleFlush(delayMs: number) {
  const current = state()
  if (current.timer) return
  current.timer = setTimeout(() => {
    current.timer = null
    void flushEventSpool()
  }, delayMs)
  // 不讓排程阻止程序結束；結束前尚未寫入的事件留在暫存檔，由下一個程序接手。
  current.timer.unref?.()
}

interface PendingFile {
  queue: SpoolQueue
  filePath: string
  queuedAt: number
}

function parseQueue(fileName: string): SpoolQueue | null {
  return QUEUES.find((queue) => fileName.startsWith(`${queue}.`)) ?? null
}

/** 依時間合併兩種待寫檔案，並以最後寫入時間接手其他程序遺留的未封存檔。 */
function collectPendingFiles() {
  const directory = eventSpoolDirectory()
  const pending: PendingFile[] = []
  let hasPendingOrphans = false
  let names: string[]
  try {
    names = fs.readdirSync(directory)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { pending, hasPendingOrphans }
    throw cause
  }
  const current = state()
  const ownOpen = new Set(
    Object.values(current.open).map((opened) => path.basename(opened.filePath))
  )
  for (const name of names) {
    const queue = parseQueue(name)
    if (!queue) continue
    const filePath = path.join(directory, name)
    if (name.endsWith(READY_SUFFIX)) {
      const queuedAt = Number.parseInt(name.slice(queue.length + 1), 10) || 0
      pending.push({ queue, filePath, queuedAt })
      continue
    }
    if (!name.endsWith(OPEN_SUFFIX) || ownOpen.has(name)) continue
    try {
      const queuedAt = Math.trunc(fs.statSync(filePath).mtimeMs)
      if (Date.now() - queuedAt < ORPHAN_AFTER_MS) {
        hasPendingOrphans = true
        continue
      }
      current.sequence += 1
      const adopted = path.join(
        directory,
        `${queue}.${queuedAt}-${current.instanceId}-${String(current.sequence).padStart(6, "0")}${READY_SUFFIX}`
      )
      fs.renameSync(filePath, adopted)
      pending.push({ queue, filePath: adopted, queuedAt })
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") {
        hasPendingOrphans = true
        if (noticeDue(`adopt_failed|${queue}`)) {
          logger.error("event_spool_adopt_failed", { queue, error: errorMessage(cause) })
        }
      }
    }
  }
  pending.sort(
    (left, right) => left.queuedAt - right.queuedAt || left.filePath.localeCompare(right.filePath)
  )
  return { pending, hasPendingOrphans }
}

function readRows(file: PendingFile): unknown[] {
  const rows: unknown[] = []
  const lines = fs.readFileSync(file.filePath, "utf8").split("\n")
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line))
    } catch {
      // 只可能是程序在寫入途中被強制結束留下的半行；把原文留在檔案日誌，不靜默丟棄。
      // 原文先脫敏再寫檔：半行 JSON 可能含完整 Email／IP／Bearer token，
      // 不可原樣寫進長期留存的檔案日誌（D L14）。
      logger.error("event_spool_unreadable_line", {
        queue: file.queue,
        line: redactFreeText(line).slice(0, 2000)
      })
    }
  }
  return rows
}

function plainObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// createdAt 不由這裡指定（資料庫會以寫入當下的時間為準）；實際發生時間併入 JSON 欄位。
function toErrorEventData(row: unknown): Prisma.ErrorEventCreateManyInput {
  const { occurredAt, context, ...columns } = plainObject(sanitizeForDatabase(row))
  return {
    ...columns,
    context: { ...plainObject(context), occurredAt } as Prisma.InputJsonValue
  } as Prisma.ErrorEventCreateManyInput
}

function toAuditLogData(row: unknown): Prisma.AuditLogCreateManyInput {
  const { occurredAt, target, ...columns } = plainObject(sanitizeForDatabase(row))
  return {
    ...columns,
    target: { ...plainObject(target), occurredAt } as Prisma.InputJsonValue
  } as Prisma.AuditLogCreateManyInput
}

async function writeBatch(file: PendingFile, rows: unknown[]) {
  if (rows.length === 0) return
  if (file.queue === "error-event") {
    await prisma.errorEvent.createMany({
      data: rows.map(toErrorEventData),
      skipDuplicates: true
    })
    return
  }
  const created = await prisma.auditLog.createManyAndReturn({
    data: rows.map(toAuditLogData),
    skipDuplicates: true
  })
  // 與即時寫入相同：資料庫確認寫入後才寫稽核檔案副本，失敗只通報不影響已保存的紀錄。
  for (const record of created) {
    try {
      auditLogger.info("audit", record)
    } catch (cause) {
      console.error("[audit] failed to write audit log file entry", errorMessage(cause))
    }
  }
}

// 只採用明確的資料錯誤碼。列舉值等 schema 相容性問題可能在資料庫完成更新後恢復。
const INVALID_ROW_SQLSTATES = new Set([
  "22001", // 資料超出欄位長度
  "22003", // 數值超出範圍
  "22021", // 字元不在資料庫編碼範圍內
  "22P05" // 字元無法轉換
])

function isInvalidRowError(cause: unknown) {
  if (cause instanceof Prisma.PrismaClientValidationError) return true
  if (!(cause instanceof Prisma.PrismaClientKnownRequestError)) return false

  // Prisma 的 PostgreSQL adapter 會將原始 SQLSTATE 保留在底層錯誤裡。
  const driverError = cause.meta?.driverAdapterError as
    | { cause?: { originalCode?: unknown } }
    | undefined
  const sqlState = driverError?.cause?.originalCode
  return typeof sqlState === "string" && INVALID_ROW_SQLSTATES.has(sqlState)
}

/** 把資料庫拒收的事件連同原因另存，並記錄到應用程式日誌。寫檔失敗時拋出，原檔保留。 */
function quarantineRows(file: PendingFile, rejected: Array<{ row: unknown; error: string }>) {
  const current = state()
  current.sequence += 1
  const name = `${file.queue}.${Date.now()}-${current.instanceId}-${String(current.sequence).padStart(6, "0")}${REJECTED_SUFFIX}`
  const filePath = path.join(path.dirname(file.filePath), name)
  fs.writeFileSync(filePath, rejected.map((entry) => `${JSON.stringify(entry)}\n`).join(""))
  logger.error("event_spool_rows_rejected", {
    queue: file.queue,
    rows: rejected.length,
    file: filePath,
    firstError: rejected[0]?.error
  })
}

/**
 * 寫入一個暫存檔。只有明確的資料錯誤才逐筆隔離；寫入服務異常或原因未明時拋出，
 * 保留原檔以便退避重試。唯讀的資料庫仍能回應查詢，因此以實際寫入錯誤判斷。
 */
async function writeFile(file: PendingFile) {
  const rows = readRows(file)
  try {
    await writeBatch(file, rows)
    return
  } catch (cause) {
    if (!isInvalidRowError(cause)) throw cause
  }
  const rejected: Array<{ row: unknown; error: string }> = []
  for (const row of rows) {
    try {
      // 已寫入的列在重試時由 skipDuplicates 略過，中途中斷也不會重複。
      await writeBatch(file, [row])
    } catch (cause) {
      if (!isInvalidRowError(cause)) throw cause
      rejected.push({ row, error: errorMessage(cause) })
    }
  }
  if (rejected.length > 0) quarantineRows(file, rejected)
}

async function flushOnce() {
  const current = state()
  // 先清理逾期的隔離檔，再封存自己手上的檔案。
  try {
    cleanupRejectedFiles()
  } catch {
    // 清理失敗不影響本輪寫入。
  }
  // 先封存自己手上的檔案：這一步只動本機檔案，資料庫無法寫入時也照常進行。
  sealAllOpenFiles()
  const { pending, hasPendingOrphans } = collectPendingFiles()
  if (pending.length > BACKLOG_WARN_FILES && noticeDue("backlog")) {
    logger.warn("event_spool_backlog", {
      pendingFiles: pending.length,
      approximateRows: pending.length * BATCH_ROWS,
      directory: eventSpoolDirectory()
    })
  }
  if (Date.now() < current.retryAt) {
    if (pending.length > 0 || hasPendingOrphans || Object.keys(current.open).length > 0) {
      scheduleFlush(Math.max(current.retryAt - Date.now(), FLUSH_INTERVAL_MS))
    }
    return
  }
  let written = 0
  for (const file of pending.slice(0, MAX_BATCHES_PER_TICK)) {
    try {
      await writeFile(file)
      fs.rmSync(file.filePath, { force: true })
      written += 1
    } catch (cause) {
      current.failures += 1
      if (noticeDue("flush_failed")) {
        logger.error("event_spool_flush_failed", {
          queue: file.queue,
          pendingFiles: pending.length,
          error: errorMessage(cause)
        })
      }
      // 檔案保留；退避後重試，避免資料庫異常時每秒重複失敗。
      const delay = Math.min(FLUSH_INTERVAL_MS * 2 ** current.failures, MAX_RETRY_DELAY_MS)
      current.retryAt = Date.now() + delay
      scheduleFlush(delay)
      return
    }
  }
  current.failures = 0
  current.retryAt = 0
  // 還有檔案沒處理完，或這段期間又有新事件進來時才排下一次；
  // 沒有待處理的事件就不再排程，閒置的服務不會因此產生任何資料庫流量。
  if (pending.length > written || hasPendingOrphans || Object.keys(current.open).length > 0) {
    scheduleFlush(FLUSH_INTERVAL_MS)
  }
}

/**
 * 執行一輪分批寫入（最多 MAX_BATCHES_PER_TICK 批）。排程會自動呼叫；同一時間只會有
 * 一輪在執行。永不拋出例外。
 */
export function flushEventSpool(): Promise<void> {
  const current = state()
  if (current.running) {
    // 保留下一輪掃描，接續本輪開始後才封存的檔案。
    current.flushAgain = true
    return current.running
  }
  current.running = flushOnce()
    .catch((cause) => {
      if (noticeDue("flush_crashed")) {
        logger.error("event_spool_flush_failed", { error: errorMessage(cause) })
      }
      scheduleFlush(MAX_RETRY_DELAY_MS)
    })
    .finally(() => {
      current.running = null
      if (current.flushAgain) {
        current.flushAgain = false
        scheduleFlush(FLUSH_INTERVAL_MS)
      }
    })
  return current.running
}

/**
 * 服務啟動時呼叫：接手上一個程序留下的暫存檔，並在收到停止訊號時把手上的事件封存，
 * 讓下一個程序可以接手。
 */
export function startEventSpool() {
  const current = state()
  scheduleFlush(0)
  // 上一個程序剛結束時，它的未封存檔還不夠舊；稍後再檢查一次才接得到。
  setTimeout(() => void flushEventSpool(), ORPHAN_AFTER_MS + 15_000).unref?.()
  if (current.shutdownRegistered) return
  current.shutdownRegistered = true
  const onShutdown = () => {
    sealAllOpenFiles()
    void flushEventSpool()
  }
  process.once("SIGTERM", onShutdown)
  process.once("SIGINT", onShutdown)
}

/** 僅供測試：關閉檔案控制代碼並清掉排程，讓每個測試從乾淨的狀態開始。 */
export function resetEventSpoolForTests() {
  const current = globalThis.__rollcallEventSpool
  if (!current) return
  if (current.timer) clearTimeout(current.timer)
  for (const opened of Object.values(current.open)) {
    try {
      fs.closeSync(opened.fd)
    } catch {
      // 測試清理：忽略已關閉的控制代碼。
    }
  }
  globalThis.__rollcallEventSpool = undefined
}
