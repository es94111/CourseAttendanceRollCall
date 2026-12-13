import { URL } from "node:url"

export interface RagicFieldMap {
  courseName: string
  courseId: string
  sessionId: string
  sessionStatus: string
  studentId: string
  studentCode: string
  studentName: string
  sessionDate: string
  status: string
  attendedAt: string
  isManual: string
  externalKey: string
  lastSyncedAt: string
}

export interface RagicConfig {
  enabled: boolean
  baseUrl: string
  apiKey: string
  account: string
  tabFolder: string
  sheetIndex: string
  apiVersion: string
  timeoutMs: number
  freeRecordLimit: number
  fields: RagicFieldMap
}

export interface RagicCapacity {
  count: number
  limit: number
  atCapacity: boolean
  warning: boolean
}

export interface RagicConnectionTestResult {
  enabled: boolean
  reachable: boolean
  recordCount: number | null
  message: string
}

export class RagicConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RagicConfigError"
  }
}

export class RagicApiError extends Error {
  readonly status: number | null
  readonly code: string | number | null
  readonly retryable: boolean

  constructor(
    message: string,
    options: {
      status?: number | null
      code?: string | number | null
      retryable?: boolean
    } = {}
  ) {
    super(message)
    this.name = "RagicApiError"
    this.status = options.status ?? null
    this.code = options.code ?? null
    this.retryable = options.retryable ?? false
  }
}

const DEFAULT_API_VERSION = "2025-01-01"
const DEFAULT_TIMEOUT_MS = 8_000
const FREE_RECORD_LIMIT = 1_000

const fieldEnvironmentNames: Array<[keyof RagicFieldMap, string]> = [
  ["courseName", "RAGIC_FIELD_COURSE_NAME"],
  ["courseId", "RAGIC_FIELD_COURSE_ID"],
  ["sessionId", "RAGIC_FIELD_SESSION_ID"],
  ["sessionStatus", "RAGIC_FIELD_SESSION_STATUS"],
  ["studentId", "RAGIC_FIELD_STUDENT_ID"],
  ["studentCode", "RAGIC_FIELD_STUDENT_CODE"],
  ["studentName", "RAGIC_FIELD_STUDENT_NAME"],
  ["sessionDate", "RAGIC_FIELD_SESSION_DATE"],
  ["status", "RAGIC_FIELD_STATUS"],
  ["attendedAt", "RAGIC_FIELD_ATTENDED_AT"],
  ["isManual", "RAGIC_FIELD_IS_MANUAL"],
  ["externalKey", "RAGIC_FIELD_SYNC_KEY"],
  ["lastSyncedAt", "RAGIC_FIELD_LAST_SYNCED_AT"]
]

export function isRagicEnabled() {
  return process.env.RAGIC_ENABLED === "true"
}

export function isRagicWorkerConfigured() {
  return Boolean(process.env.RAGIC_WORKER_TOKEN?.trim())
}

export function getRagicConfig(): RagicConfig {
  const enabled = isRagicEnabled()
  const baseUrl = (process.env.RAGIC_BASE_URL ?? "").trim().replace(/\/+$/, "")
  const apiKey = (process.env.RAGIC_API_KEY ?? "").trim()
  const account = (process.env.RAGIC_ACCOUNT ?? "").trim()
  const tabFolder = (process.env.RAGIC_TAB_FOLDER ?? "").trim()
  const sheetIndex = (process.env.RAGIC_SHEET_INDEX ?? "").trim()
  const apiVersion = (process.env.RAGIC_API_VERSION ?? DEFAULT_API_VERSION).trim()
  const timeoutMs = readPositiveInteger(process.env.RAGIC_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)
  const fields = Object.fromEntries(
    fieldEnvironmentNames.map(([key, environmentName]) => [
      key,
      (process.env[environmentName] ?? "").trim()
    ])
  ) as unknown as RagicFieldMap

  if (!enabled) {
    return {
      enabled,
      baseUrl,
      apiKey: "",
      account,
      tabFolder,
      sheetIndex,
      apiVersion,
      timeoutMs,
      freeRecordLimit: FREE_RECORD_LIMIT,
      fields
    }
  }

  const missingEnvironmentNames = [
    ["RAGIC_BASE_URL", baseUrl],
    ["RAGIC_API_KEY", apiKey],
    ["RAGIC_ACCOUNT", account],
    ["RAGIC_TAB_FOLDER", tabFolder],
    ["RAGIC_SHEET_INDEX", sheetIndex],
    ...fieldEnvironmentNames.map(([key, environmentName]) => [environmentName, fields[key]])
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name)

  if (missingEnvironmentNames.length > 0) {
    throw new RagicConfigError(`Ragic 設定缺少：${missingEnvironmentNames.join(", ")}`)
  }

  let parsedBaseUrl: URL
  try {
    parsedBaseUrl = new URL(baseUrl)
  } catch {
    throw new RagicConfigError("RAGIC_BASE_URL 不是有效網址")
  }
  if (parsedBaseUrl.protocol !== "https:") {
    throw new RagicConfigError("RAGIC_BASE_URL 必須使用 HTTPS")
  }
  // userinfo 不可出現在 base URL（B Low-3）：https://user:pass@www.ragic.com
  // 這類寫法會把帳密帶進每次請求的 URL，記進日誌與錯誤訊息即外洩；
  // Ragic API 金鑰走專用標頭，不需要也不應該寫在網址裡。
  if (parsedBaseUrl.username || parsedBaseUrl.password) {
    throw new RagicConfigError("RAGIC_BASE_URL 不可包含帳密")
  }
  const hostname = parsedBaseUrl.hostname.toLowerCase()
  if (hostname !== "ragic.com" && !hostname.endsWith(".ragic.com")) {
    throw new RagicConfigError("RAGIC_BASE_URL 必須是 Ragic 官方網域")
  }
  if (parsedBaseUrl.pathname !== "/" || parsedBaseUrl.search || parsedBaseUrl.hash) {
    throw new RagicConfigError("RAGIC_BASE_URL 只能包含官方主機，不可包含路徑或查詢參數")
  }
  if (!/^\d+$/.test(sheetIndex)) {
    throw new RagicConfigError("RAGIC_SHEET_INDEX 必須是正整數")
  }
  // 帳號與資料夾的路徑段不得是 "."／".."（B Low 觀察）：與 buildSheetUrl
  // 的檢查同一規則，這裡先在設定載入時就拒絕，錯誤訊息直接指出環境變數。
  const dotSegment = [account, ...tabFolder.split("/")].find(
    (part) => part === "." || part === ".."
  )
  if (dotSegment) {
    throw new RagicConfigError("Ragic 帳號或資料夾名稱不可包含 . 或 .. 路徑段")
  }
  const invalidFieldNames = Object.entries(fields)
    .filter(([, value]) => !/^\d+$/.test(value))
    .map(([key]) => key)
  if (invalidFieldNames.length > 0) {
    throw new RagicConfigError("Ragic Field ID 必須是正整數")
  }

  return {
    enabled,
    baseUrl,
    apiKey,
    account,
    tabFolder,
    sheetIndex,
    apiVersion,
    timeoutMs,
    freeRecordLimit: FREE_RECORD_LIMIT,
    fields
  }
}

export async function createRagicRecord(values: Record<string, string>) {
  const config = getRagicConfig()
  return requestRagic<Record<string, unknown>>(config, "POST", buildSheetUrl(config), values)
}

export async function updateRagicRecord(recordId: string, values: Record<string, string>) {
  const config = getRagicConfig()
  return requestRagic<Record<string, unknown>>(
    config,
    "PATCH",
    buildSheetUrl(config, recordId),
    values
  )
}

export async function findRagicRecordByExternalKey(externalKey: string) {
  // where 參數是 Ragic 的逗號分隔查詢語法：externalKey 未驗證就拼接，逗號／
  // 運算子可改變查詢語義。只接受內部產生的 sync key 格式（sessionId:studentId，
  // 皆為 cuid 式英數字與 -_），其餘直接拒絕。
  if (!/^[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,64}$/.test(externalKey)) {
    throw new RagicApiError("Ragic Sync Key 格式不正確")
  }
  const config = getRagicConfig()
  const url = buildSheetUrl(config)
  url.searchParams.set("api", "")
  url.searchParams.set("version", config.apiVersion)
  url.searchParams.set("subtables", "0")
  url.searchParams.set("limit", "2")
  url.searchParams.set("where", `${config.fields.externalKey},eq,${externalKey}`)
  const payload = await requestRagic<Record<string, unknown>>(config, "GET", url)
  const recordIds = listRagicRecordIds(payload)
  if (recordIds.length > 1) {
    throw new RagicApiError("Ragic Sync Key 對應到多筆資料，請先清理重複紀錄")
  }
  return recordIds[0] ?? null
}

export async function upsertRagicAttendance(
  externalKey: string,
  values: Record<string, string>
): Promise<{ recordId: string; created: boolean }> {
  const existingId = await findRagicRecordByExternalKey(externalKey)
  if (existingId) {
    await updateRagicRecord(existingId, values)
    return { recordId: existingId, created: false }
  }

  const createdPayload = await createRagicRecord(values)
  const createdId = firstRagicRecordId(createdPayload)
  if (createdId) return { recordId: createdId, created: true }

  // Ragic may return a success envelope without the new node id. Query the
  // external key once more so the local job can still store the canonical id.
  const queriedId = await findRagicRecordByExternalKey(externalKey)
  if (queriedId) return { recordId: queriedId, created: true }
  throw new RagicApiError("Ragic 建立紀錄成功，但未取得紀錄 ID", { retryable: true })
}

export async function testRagicConnection(): Promise<RagicConnectionTestResult> {
  if (!isRagicEnabled()) {
    return { enabled: false, reachable: false, recordCount: null, message: "Ragic 未啟用" }
  }
  try {
    const config = getRagicConfig()
    const url = buildSheetUrl(config)
    url.searchParams.set("api", "")
    url.searchParams.set("version", config.apiVersion)
    url.searchParams.set("subtables", "0")
    url.searchParams.set("limit", "1")
    const payload = await requestRagic<Record<string, unknown>>(config, "GET", url)
    return {
      enabled: true,
      reachable: true,
      recordCount: listRagicRecordIds(payload).length,
      message: "Ragic 連線成功"
    }
  } catch (cause) {
    return {
      enabled: true,
      reachable: false,
      recordCount: null,
      message: safeRagicErrorMessage(cause)
    }
  }
}

/**
 * 容量查詢要抓 limit=自由版上限 的整張表，非常昂貴；管理員面板會反覆開啟，
 * 因此以 sheet 為 key 快取 5 分鐘，並提供 force 供「重新整理」按鈕使用。
 */
const CAPACITY_CACHE_TTL_MS = 5 * 60_000

let capacityCache: { key: string; expiresAt: number; value: RagicCapacity } | null = null

export function resetRagicCapacityCache() {
  capacityCache = null
}

export async function getRagicCapacity(options: { force?: boolean } = {}): Promise<RagicCapacity> {
  const config = getRagicConfig()
  if (!config.enabled) {
    return {
      count: 0,
      limit: config.freeRecordLimit,
      atCapacity: false,
      warning: false
    }
  }
  const cacheKey = [config.baseUrl, config.account, config.tabFolder, config.sheetIndex].join("|")
  if (!options.force && capacityCache?.key === cacheKey && capacityCache.expiresAt > Date.now()) {
    return capacityCache.value
  }
  const url = buildSheetUrl(config)
  url.searchParams.set("api", "")
  url.searchParams.set("version", config.apiVersion)
  url.searchParams.set("subtables", "0")
  url.searchParams.set("limit", String(config.freeRecordLimit))
  const payload = await requestRagic<Record<string, unknown>>(config, "GET", url)
  const count = listRagicRecordIds(payload).length
  const value = {
    count,
    limit: config.freeRecordLimit,
    atCapacity: count >= config.freeRecordLimit,
    warning: count >= Math.ceil(config.freeRecordLimit * 0.9)
  }
  capacityCache = { key: cacheKey, expiresAt: Date.now() + CAPACITY_CACHE_TTL_MS, value }
  return value
}

function buildSheetUrl(config: RagicConfig, recordId?: string) {
  const pathParts = [config.account, ...config.tabFolder.split("/"), config.sheetIndex]
  if (recordId) pathParts.push(recordId)
  // 路徑段不得是 "."／".."（B Low 觀察）：encodeURIComponent 不編碼 "."，
  // new URL 會把 ".." 段正規化折掉（…/acct/../5 變成 …/5），可能打到
  // 非預期 sheet。account／tabFolder 只來自環境變數，控制 env 的攻擊者
  // 本就有 API key，但設定錯誤仍不該靜默改指目標；在建 URL 前先拒絕。
  if (pathParts.some((part) => part === "." || part === "..")) {
    throw new RagicConfigError("Ragic 帳號或資料夾名稱不可包含 . 或 .. 路徑段")
  }
  return new URL(
    `${config.baseUrl}/${pathParts
      .filter(Boolean)
      .map((part) => encodeURIComponent(part))
      .join("/")}`
  )
}

async function requestRagic<T>(
  config: RagicConfig,
  method: "GET" | "POST" | "PATCH",
  url: URL,
  body?: Record<string, string>
): Promise<T> {
  if (!config.enabled) throw new RagicConfigError("Ragic 未啟用")
  if (method !== "GET") {
    url.searchParams.set("api", "")
    url.searchParams.set("version", config.apiVersion)
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs)
  try {
    const response = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${config.apiKey}`,
        ...(method === "GET" ? {} : { "Content-Type": "application/json" })
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
      // 帶 Authorization 的請求不得跟隨重新導向（B Low-3）：跟隨會把
      // API key 送到重新導向目標，改以錯誤失敗，由呼叫端處理。
      redirect: "error",
      signal: controller.signal
    })
    const text = await response.text()
    const payload = parseJsonResponse(text)
    const payloadRecord = isRecord(payload) ? payload : null
    if (!response.ok || payloadRecord?.status === "ERROR") {
      const code = payloadRecord?.code
      const message =
        typeof payloadRecord?.msg === "string" ? payloadRecord.msg : response.statusText
      throw new RagicApiError(`Ragic API ${response.status}: ${message || "請求失敗"}`, {
        status: response.status,
        code: typeof code === "string" || typeof code === "number" ? code : null,
        retryable: isRetryableStatus(response.status)
      })
    }
    return payload as T
  } catch (cause) {
    if (cause instanceof RagicApiError) throw cause
    const message =
      cause instanceof Error && cause.name === "AbortError"
        ? "Ragic API timeout"
        : "Ragic API network error"
    throw new RagicApiError(message, { retryable: true })
  } finally {
    clearTimeout(timeout)
  }
}

function parseJsonResponse(text: string): unknown {
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    return { status: "ERROR", msg: "Ragic API 回應不是有效 JSON" }
  }
}

function firstRagicRecordId(payload: unknown) {
  return listRagicRecordIds(payload)[0] ?? null
}

function listRagicRecordIds(payload: unknown): string[] {
  if (!isRecord(payload)) return []
  const ids: string[] = []
  for (const [key, value] of Object.entries(payload)) {
    if (["status", "msg", "code", "data"].includes(key)) continue
    if (!isRecord(value)) continue
    const id = value._ragicId ?? value.ragicId ?? value.recordId ?? value.id
    if (typeof id === "string" || typeof id === "number") ids.push(String(id))
    else if (/^\d+$/.test(key)) ids.push(key)
  }
  return [...new Set(ids)]
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function isRetryableStatus(status: number) {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

function readPositiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

export function safeRagicErrorMessage(cause: unknown) {
  const message =
    cause instanceof RagicConfigError || cause instanceof RagicApiError
      ? cause.message
      : cause instanceof Error
        ? cause.message
        : "Ragic 同步失敗"
  const apiKey = process.env.RAGIC_API_KEY?.trim()
  return apiKey ? message.replaceAll(apiKey, "[redacted]") : message
}
