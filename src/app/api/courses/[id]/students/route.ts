import { z } from "zod"
import { assertActorScope } from "@/lib/actor-scope"
import {
  ApiRouteError,
  courseAccessError,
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

const addStudentSchema = z.object({
  studentId: z.string().min(1).max(64, "學生 ID 過長").optional(),
  studentCode: z.string().trim().max(64, "學號過長").optional().or(z.literal("")),
  name: z.string().trim().min(1).max(120, "姓名過長").optional(),
  googleEmail: z
    .string()
    .trim()
    .max(254, "Google Email 過長")
    .email("Google Email 格式不符")
    .optional()
    .or(z.literal(""))
})

export async function GET(_request: Request, props: any) {
  const params = await props.params
  const guard = await requireStaff("GET")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  try {
    const enrollments = await prisma.courseEnrollment.findMany({
      where: { courseId: params.id },
      include: { student: true },
      orderBy: { createdAt: "asc" }
    })
    return json(
      enrollments.map(({ student }) => ({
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

export async function POST(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("student_create", "POST")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  const parsed = await parseJson(request, addStudentSchema)
  if ("response" in parsed) return parsed.response
  try {
    // 加入名單（必要時連同新建學生）與稽核同一交易：稽核失敗時異動會回滾。
    await withAuditTransaction(async (tx, audit) => {
      await assertActorScope(tx, guard.user, {
        permission: "student_create",
        courseId: params.id
      })
      const course = await tx.course.findUnique({ where: { id: params.id } })
      if (course?.status !== "active") throw new ApiRouteError("課程不存在或已封存", 404)

      let studentId = parsed.data.studentId
      let createdStudentId: string | null = null
      let studentName = parsed.data.name ?? null

      if (!studentId) {
        if (!parsed.data.name) {
          throw new ApiRouteError("新增學生需要姓名", 400)
        }
        const studentCode = parsed.data.studentCode || null
        const googleEmail = normalizeEmail(parsed.data.googleEmail)
        const existingCriteria = [
          ...(studentCode ? [{ studentCode }] : []),
          ...(googleEmail ? [{ googleEmail }] : [])
        ]
        const existing = existingCriteria.length
          ? await tx.student.findFirst({ where: { OR: existingCriteria } })
          : null
        if (existing) {
          studentId = existing.id
          studentName = existing.name
        } else {
          const student = await tx.student.create({
            data: {
              studentCode,
              name: parsed.data.name,
              googleEmail
            }
          })
          studentId = student.id
          createdStudentId = student.id
        }
      } else {
        const student = await tx.student.findUnique({
          where: { id: studentId },
          select: { name: true }
        })
        if (!student) throw new ApiRouteError("學生不存在", 404)
        studentName = student.name
      }

      const enrollment = await tx.courseEnrollment.findUnique({
        where: { studentId_courseId: { studentId, courseId: params.id } }
      })
      if (enrollment) throw new ApiRouteError("學生已在此課程中", 409)
      await tx.courseEnrollment.create({
        data: { studentId, courseId: params.id }
      })
      await audit({
        eventType: "enrollment_add",
        actorId: guard.user.id,
        actorEmail: guard.user.email ?? "",
        target: {
          courseId: params.id,
          courseName: course.name,
          studentId,
          studentName,
          ...(createdStudentId ? { createdStudentIds: [createdStudentId] } : {})
        },
        ipAddress: getClientIpMetadata(request.headers).ipAddress,
        userAgent: request.headers.get("user-agent")
      })
    })
    return json({ message: "學生已加入課程" }, { status: 201 })
  } catch (cause: any) {
    if (cause?.code === "P2002") return error("學號或 Google Email 已存在", 400)
    return handleRouteError(cause)
  }
}
