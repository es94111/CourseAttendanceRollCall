import { handleRouteError, json, requireAdmin } from "@/lib/api"
import { writeAuditLogBestEffort } from "@/lib/audit"
import { serializeAuditLogs } from "@/lib/audit-log-display"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import { escapeLikePattern } from "@/lib/student-scope"
import { endOfTaipeiDay, startOfTaipeiDay } from "@/lib/time"
import { AUDIT_EVENT_TYPES } from "@/types"

// 由型別的單一事實來源衍生，避免人工清單漏項（先前曾漏列 3 種已存在的事件）。
const ALLOWED_EVENT_TYPES: ReadonlySet<string> = new Set(AUDIT_EVENT_TYPES)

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
    const eventTypeRaw = url.searchParams.get("eventType")
    const eventType =
      eventTypeRaw && ALLOWED_EVENT_TYPES.has(eventTypeRaw) ? eventTypeRaw : undefined
    const actorEmail = url.searchParams.get("actorEmail") ?? undefined
    const where: any = {
      // 未指定事件類型時排除「檢視」事件本身：每次翻頁都會新增一筆檢視紀錄，
      // 若列入同一個遞減 offset 分頁的結果集，翻頁時紀錄會位移而重複／遺漏。
      // 以 eventType 明確篩選 audit_log_view／error_log_view 時仍可查得。
      eventType: eventType ?? { notIn: ["audit_log_view", "error_log_view"] },
      actorEmail: actorEmail
        ? { contains: escapeLikePattern(actorEmail), mode: "insensitive" }
        : undefined,
      createdAt:
        startDate || endDate
          ? {
              gte: startDate ? startOfTaipeiDay(startDate) : undefined,
              lte: endDate ? endOfTaipeiDay(endDate) : undefined
            }
          : undefined
    }
    const [total, logs] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize
      })
    ])
    const serialized = await serializeAuditLogs(logs)
    // 檢視行為本身也留痕（best-effort：檢視不應因稽核寫入失敗而失敗）。
    // 在查詢完成後才寫入，本次檢視不會出現在自己的結果裡。
    await writeAuditLogBestEffort({
      eventType: "audit_log_view",
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: {
        resultCount: total,
        page,
        pageSize,
        eventType: eventType ?? null,
        actorEmail: actorEmail ?? null,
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
