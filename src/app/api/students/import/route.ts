import { assertActorScope } from "@/lib/actor-scope"
import { ApiRouteError, error, handleRouteError, json, requirePermission } from "@/lib/api"
import { writeAuditLogBestEffort } from "@/lib/audit"
import { normalizeEmail } from "@/lib/email"
import { recordErrorEvent } from "@/lib/error-events"
import { canAccessCourse } from "@/lib/permissions"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import { assertMultipartRequest, RequestSecurityError } from "@/lib/request-security"

const MAX_CSV_BYTES = 5 * 1024 * 1024 // 5 MB
const MAX_UPLOAD_BYTES = MAX_CSV_BYTES + 512 * 1024
const MAX_CSV_ROWS = 5000

function parseCsv(text: string) {
  const lines = text.split(/\r?\n/).filter(Boolean)
  const headers =
    lines
      .shift()
      ?.split(",")
      .map((h) => h.trim()) ?? []
  return lines.map((line, index) => {
    const values = line.split(",").map((v) => v.trim())
    return {
      row: index + 2,
      studentCode: values[headers.indexOf("學號")],
      name: values[headers.indexOf("姓名")],
      googleEmail: normalizeEmail(values[headers.indexOf("Google Email")])
    }
  })
}

export async function POST(request: Request) {
  const guard = await requirePermission("student_create", "POST")
  if ("response" in guard) return guard.response
  try {
    assertMultipartRequest(request, MAX_UPLOAD_BYTES)
    const form = await request.formData()
    const file = form.get("file")
    const courseId = form.get("courseId")
    if (!(file instanceof File)) return error("請上傳 CSV 檔案", 400)
    if (file.size > MAX_CSV_BYTES) {
      return error(`CSV 檔案過大（上限 ${MAX_CSV_BYTES / 1024 / 1024} MB）`, 413)
    }
    if (typeof courseId === "string" && courseId) {
      const course = await prisma.course.findUnique({ where: { id: courseId } })
      // 無權存取的課程與不存在／已封存回應相同，避免洩漏受限課程資訊。
      if (course?.status !== "active" || !canAccessCourse(guard.user.restrictedCourseIds, courseId))
        return error("課程不存在或已封存", 404)
    }
    const rows = parseCsv(await file.text())
    if (rows.length > MAX_CSV_ROWS) {
      return error(`CSV 列數超過上限（${MAX_CSV_ROWS}）`, 413)
    }
    const seenCodes = new Set<string>()
    const seenEmails = new Set<string>()
    const errors: Array<{ row: number; reason: string }> = []
    const dbFailures: Array<{ row: number; studentCode: string | null }> = []
    let successCount = 0
    // 匯入途中權限或課程存取被收回時，停止處理剩餘的列。
    let revoked: ApiRouteError | null = null
    const importCourseId = typeof courseId === "string" && courseId ? courseId : null

    for (const row of rows) {
      if (!row.name) {
        errors.push({ row: row.row, reason: "姓名為必填" })
        continue
      }
      if (row.name.length > 120) {
        errors.push({ row: row.row, reason: "姓名過長" })
        continue
      }
      if (row.studentCode && row.studentCode.length > 64) {
        errors.push({ row: row.row, reason: "學號過長" })
        continue
      }
      if (row.googleEmail && row.googleEmail.length > 254) {
        errors.push({ row: row.row, reason: "Google Email 過長" })
        continue
      }
      if (row.googleEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.googleEmail)) {
        errors.push({ row: row.row, reason: "Google Email 格式不符" })
        continue
      }
      if (
        (row.studentCode && seenCodes.has(row.studentCode)) ||
        (row.googleEmail && seenEmails.has(row.googleEmail))
      ) {
        errors.push({ row: row.row, reason: "CSV 檔案內含重複資料" })
        continue
      }
      if (row.studentCode) seenCodes.add(row.studentCode)
      if (row.googleEmail) seenEmails.add(row.googleEmail)
      try {
        await prisma.$transaction(async (tx) => {
          // 每一列各自一筆交易，因此每一列都以當下的權限與課程範圍為準。
          await assertActorScope(tx, guard.user, {
            permission: "student_create",
            courseId: importCourseId,
            courseNotFoundMessage: "課程不存在或已封存"
          })
          const student = await tx.student.create({
            data: {
              studentCode: row.studentCode || null,
              name: row.name,
              googleEmail: row.googleEmail || null
            }
          })
          if (typeof courseId === "string" && courseId) {
            await tx.courseEnrollment.create({
              data: { courseId, studentId: student.id }
            })
          }
        })
        successCount += 1
      } catch (cause) {
        if (cause instanceof ApiRouteError) {
          revoked = cause
          break
        }
        errors.push({ row: row.row, reason: "學號或 Google Email 已存在" })
        dbFailures.push({ row: row.row, studentCode: row.studentCode || null })
      }
    }

    // 逐列異動已各自交易提交，無法再以 fail-closed 回滾整批；摘要稽核採 best-effort，
    // 寫入失敗時 audit 模組會另外留下 audit_write_lost 告警，不會靜默遺失。
    await writeAuditLogBestEffort({
      eventType: "student_import",
      actorId: guard.user.id,
      actorEmail: guard.user.email ?? "",
      target: {
        courseId: typeof courseId === "string" && courseId ? courseId : null,
        totalRows: rows.length,
        createdCount: successCount,
        skippedCount: errors.length - dbFailures.length,
        failedCount: dbFailures.length
      },
      ipAddress: getClientIpMetadata(request.headers).ipAddress,
      userAgent: request.headers.get("user-agent")
    })
    // 資料庫寫入失敗的列彙總為一筆錯誤事件（逐列原因仍在回應中逐筆回報給管理員）。
    if (dbFailures.length > 0) {
      await recordErrorEvent({
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        message: "學生匯入部分列寫入失敗（學號或 Google Email 已存在）",
        path: "/api/students/import",
        method: "POST",
        userId: guard.user.id,
        userEmail: guard.user.email ?? undefined,
        courseId: typeof courseId === "string" && courseId ? courseId : undefined,
        detail: {
          failedCount: dbFailures.length,
          sample: dbFailures.slice(0, 20)
        }
      })
    }

    // 已匯入的列各自提交且已寫入上方的摘要稽核；回應則如實反映權限已被收回。
    if (revoked) return handleRouteError(revoked)
    return json({ successCount, skipCount: errors.length, errors })
  } catch (cause) {
    if (cause instanceof RequestSecurityError) return error(cause.message, cause.status)
    return handleRouteError(cause)
  }
}
