const DEFAULT_MAX_JSON_BYTES = 64 * 1024

export class RequestSecurityError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = "RequestSecurityError"
  }
}

function firstHeaderValue(value: string | null) {
  return value?.split(",")[0]?.trim() || null
}

function configuredOrigin() {
  const value = process.env.NEXTAUTH_URL?.trim() || process.env.AUTH_URL?.trim()
  if (!value) return null
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

function requestOriginFromHeaders(headers: Headers) {
  // 正式環境：沒有設定 NEXTAUTH_URL / AUTH_URL 時，不以 Host 標頭推導 Origin。
  // Host 可由呼叫端任意指定，推導等於信任攻擊者提供的來源。開發環境才允許
  // Host 退回（本機開發無固定網址）。
  if (process.env.NODE_ENV === "production" && !configuredOrigin()) return null
  const host =
    firstHeaderValue(headers.get("x-forwarded-host")) ?? firstHeaderValue(headers.get("host"))
  if (!host) return null

  const forwardedProto = firstHeaderValue(headers.get("x-forwarded-proto"))
  const protocol = forwardedProto ?? (process.env.NODE_ENV === "production" ? "https" : "http")
  if (protocol !== "http" && protocol !== "https") return null

  try {
    return new URL(`${protocol}://${host}`).origin
  } catch {
    return null
  }
}

/**
 * Validates browser request provenance.
 *
 * 預設（requireProvenance=false）維持舊行為：無 Origin / Sec-Fetch-Site 的
 * 非瀏覽器呼叫端放行，供公開端點與既有測試使用。
 *
 * Cookie 驗證請求必須傳 requireProvenance=true（見 requireUser）：此時
 * Origin 與 Sec-Fetch-Site 至少其一必須存在且可信，無任何來源標頭即拒絕。
 * 過去「無 Origin 即放行」讓 CSRF 可用無 Origin 的請求繞過。Server-to-server
 * 呼叫不要走 cookie 驗證，改用專用 Bearer token（Ragic worker、log-retention
 * 內部端點），不要靠放行無 Origin 來容納它們。
 */
export function hasTrustedRequestOrigin(
  headers: Headers,
  options: { requireProvenance?: boolean } = {}
) {
  const fetchSite = headers.get("sec-fetch-site")?.toLowerCase()
  if (fetchSite === "cross-site") return false

  const origin = headers.get("origin")
  if (!origin) {
    if (options.requireProvenance && !fetchSite) return false
    return true
  }
  if (origin === "null") return false

  let normalizedOrigin: string
  try {
    normalizedOrigin = new URL(origin).origin
  } catch {
    return false
  }

  const expectedOrigin = configuredOrigin() ?? requestOriginFromHeaders(headers)
  return Boolean(expectedOrigin && normalizedOrigin === expectedOrigin)
}

function normalizedMediaType(contentType: string | null) {
  return contentType?.split(";")[0]?.trim().toLowerCase() ?? ""
}

function parseContentLength(request: Request) {
  const value = request.headers.get("content-length")
  if (value === null) return null
  if (!/^\d+$/.test(value)) {
    throw new RequestSecurityError("Content-Length 格式錯誤", 400)
  }
  return Number(value)
}

export async function readBoundedJsonBody(
  request: Request,
  maxBytes = DEFAULT_MAX_JSON_BYTES
): Promise<unknown> {
  const mediaType = normalizedMediaType(request.headers.get("content-type"))
  if (mediaType !== "application/json" && !mediaType.endsWith("+json")) {
    throw new RequestSecurityError("Content-Type 必須為 application/json", 415)
  }

  const contentLength = parseContentLength(request)
  if (contentLength !== null && contentLength > maxBytes) {
    throw new RequestSecurityError(`JSON 資料不得超過 ${maxBytes} bytes`, 413)
  }

  if (!request.body) {
    throw new RequestSecurityError("資料格式錯誤", 400)
  }

  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let totalBytes = 0
  let text = ""

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    totalBytes += value.byteLength
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new RequestSecurityError(`JSON 資料不得超過 ${maxBytes} bytes`, 413)
    }
    text += decoder.decode(value, { stream: true })
  }
  text += decoder.decode()

  try {
    return JSON.parse(text)
  } catch {
    throw new RequestSecurityError("資料格式錯誤", 400)
  }
}

export function assertMultipartRequest(
  request: Request,
  maxBytes: number,
  requireContentLength = true
) {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? ""
  if (!contentType.startsWith("multipart/form-data;") || !contentType.includes("boundary=")) {
    throw new RequestSecurityError("Content-Type 必須為 multipart/form-data", 415)
  }

  const contentLength = parseContentLength(request)
  if (contentLength === null && requireContentLength) {
    throw new RequestSecurityError("上傳檔案時必須提供 Content-Length", 411)
  }
  if (contentLength !== null && contentLength > maxBytes) {
    throw new RequestSecurityError(`上傳資料不得超過 ${maxBytes} bytes`, 413)
  }
}
