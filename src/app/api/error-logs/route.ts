import { handleRouteError, json, requireAdmin } from "@/lib/api"
import { writeAuditLogBestEffort } from "@/lib/audit"
import { ERROR_CODE_META } from "@/lib/error-codes"
import { serializeErrorLogs } from "@/lib/error-log-display"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import { escapeLikePattern } from "@/lib/student-scope"
import { endOfTaipeiDay, startOfTaipeiDay } from "@/lib/time"

const ALLOWED_CODES = new Set(Object.keys(ERROR_CODE_META))
const ALLOWED_SEVERITIES = new Set(["info", "warning", "error", "critical"])

function clampInt(value: string | null, fallback: number, min: number, max: number) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(Math.trunc(parsed), min), max)
}

export async function GET(request: Request) {
  const guard = await requireAdmin("GET")
  if ("response" in guard) return guard.response
  try {
    const url = new URL(request.url)
    const page = clampInt(url.searchParams.get("page"), 1, 1, 100_000)
    const pageSize = clampInt(url.searchParams.get("pageSize"), 50, 1, 200)
    const startDate = url.searchParams.get("startDate")
    const endDate = url.searchParams.get("endDate")
    const codeRaw = url.searchParams.get("code")
    const code = codeRaw && ALLOWED_CODES.has(codeRaw) ? codeRaw : undefined
    const severityRaw = url.searchParams.get("severity")
    const severity = severityRaw && ALLOWED_SEVERITIES.has(severityRaw) ? severityRaw : undefined
    const userEmail = url.searchParams.get("userEmail") ?? undefined
    const search = url.searchParams.get("search") ?? undefined
    const sessionId = url.searchParams.get("sessionId") ?? undefined
    const studentId = url.searchParams.get("studentId") ?? undefined
    const where: any = {
      code,
      severity,
      sessionId,
      studentId,
      userEmail: userEmail
        ? { contains: escapeLikePattern(userEmail), mode: "insensitive" }
        : undefined,
      message: search ? { contains: escapeLikePattern(search), mode: "insensitive" } : undefined,
      createdAt:
        startDate || endDate
          ? {
              gte: startDate ? startOfTaipeiDay(startDate) : undefined,
              lte: endDate ? endOfTaipeiDay(endDate) : undefined
            }
          : undefined
    }
    const [total, logs] = await Promise.all([
      prisma.errorEvent.count({ where }),
      prisma.errorEvent.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize
      })
    ])
    const serialized = await serializeErrorLogs(logs)
    // 檢視行為本身也留痕（best-effort：檢視不應因稽核寫入失敗而失敗）。
    await writeAuditLogBestEffort({
      eventType: "error_log_view",
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: {
        resultCount: total,
        page,
        pageSize,
        code: code ?? null,
        severity: severity ?? null,
        userEmail: userEmail ?? null,
        sessionId: sessionId ?? null,
        studentId: studentId ?? null,
        startDate: startDate ?? null,
        endDate: endDate ?? null
      },
      ipAddress: getClientIpMetadata(request.headers).ipAddress,
      userAgent: request.headers.get("user-agent")
    })
    return json({
      total,
      page,
      pageSize,
      logs: serialized
    })
  } catch (cause) {
    return handleRouteError(cause)
  }
}
