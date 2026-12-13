import { handleRouteError, json, requirePermission, sessionAccessError } from "@/lib/api"
import { generateToken } from "@/lib/hmac"
import { buildCheckinUrl, generateQRCodeDataURL } from "@/lib/qrcode"
import { expireSessionIfNeeded } from "@/lib/session-expiry"

export async function GET(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("session_open", "GET")
  if ("response" in guard) return guard.response
  try {
    const session = await expireSessionIfNeeded(params.id)
    if (!session) return json({ error: "點名 Session 不存在" }, { status: 404 })
    const accessError = sessionAccessError(guard.user, session.courseId)
    if (accessError) return accessError
    const validityMs = session.qrCodeValiditySeconds * 1000
    const issuedAt = Date.now()
    const token = generateToken(params.id, issuedAt, session.qrCodeValiditySeconds)
    const expiresAt = new Date(issuedAt + validityMs)
    const checkinUrl = buildCheckinUrl(
      request,
      params.id,
      token,
      session.qrCodeValiditySeconds,
      session.gracePeriodSeconds
    )
    return json({
      token,
      checkinUrl,
      qrcodeDataUrl: await generateQRCodeDataURL(checkinUrl),
      expiresAt: expiresAt.toISOString(),
      validitySeconds: session.qrCodeValiditySeconds,
      remainingSeconds: Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000))
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
