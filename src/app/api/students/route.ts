import { assertActorScope } from "@/lib/actor-scope"
import {
  error,
  handleRouteError,
  json,
  parseJson,
  requirePermission,
  requireStaff
} from "@/lib/api"
import { withAuditTransaction } from "@/lib/audit"
import { normalizeEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"
import { getClientIpMetadata } from "@/lib/request-ip"
import { visibleStudentWhere } from "@/lib/student-scope"
import { studentSchema } from "@/lib/validation"

export async function GET() {
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  try {
    // 受限使用者只會拿到自己可存取課程的學生；跨課程加人改用課程底下的搜尋端點。
    const students = await prisma.student.findMany({
      where: visibleStudentWhere(guard.user.restrictedCourseIds),
      orderBy: [{ studentCode: "asc" }, { name: "asc" }]
    })
    return json(
      students.map((student) => ({
        id: student.id,
        studentCode: student.studentCode,
        name: student.name,
        googleEmail: student.googleEmail,
        isGoogleLinked: Boolean(student.userId)
      }))
    )
  } catch (cause) {
    return handleRouteError(cause)
  }
}

export async function POST(request: Request) {
  const guard = await requirePermission("student_create", "POST")
  if ("response" in guard) return guard.response
  const parsed = await parseJson(request, studentSchema)
  if ("response" in parsed) return parsed.response
  try {
    // 建立與稽核同一交易：稽核失敗時學生不會建立。
    const student = await withAuditTransaction(async (tx, audit) => {
      await assertActorScope(tx, guard.user, { permission: "student_create" })
      const created = await tx.student.create({
        data: {
          studentCode: parsed.data.studentCode || null,
          name: parsed.data.name,
          googleEmail: normalizeEmail(parsed.data.googleEmail)
        }
      })
      await audit({
        eventType: "student_create",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: {
          studentId: created.id,
          studentCode: created.studentCode,
          studentName: created.name
        },
        newValue: {
          studentCode: created.studentCode,
          name: created.name,
          googleEmail: created.googleEmail
        },
        ipAddress: getClientIpMetadata(request.headers).ipAddress,
        userAgent: request.headers.get("user-agent")
      })
      return created
    })
    return json(student, { status: 201 })
  } catch (cause: any) {
    if (cause?.code === "P2002") return error("學號或 Google Email 已存在", 409)
    return handleRouteError(cause)
  }
}
