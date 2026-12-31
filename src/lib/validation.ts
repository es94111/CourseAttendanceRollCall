import { z } from "zod"
import { PERMISSION_KEYS } from "@/lib/permission-keys"

const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/
const MAX_NAME_LENGTH = 120
const MAX_ID_LENGTH = 64
const MAX_REASON_LENGTH = 500

const courseBaseSchema = z.object({
  name: z.string().trim().min(1, "課程名稱必填").max(MAX_NAME_LENGTH, "課程名稱過長"),
  dayOfWeek: z.number().int().min(0).max(6),
  startTime: z.string().regex(timePattern, "開始時間格式需為 HH:MM"),
  endTime: z.string().regex(timePattern, "結束時間格式需為 HH:MM"),
  lateThresholdMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .default(0)
})

export const courseSchema = courseBaseSchema.refine((data) => data.endTime > data.startTime, {
  message: "結束時間必須晚於開始時間",
  path: ["endTime"]
})

export const coursePatchSchema = courseBaseSchema
  .partial()
  .refine(
    (data: Partial<z.infer<typeof courseBaseSchema>>) =>
      !data.startTime || !data.endTime || data.endTime > data.startTime,
    { message: "結束時間必須晚於開始時間", path: ["endTime"] }
  )

export const studentSchema = z.object({
  studentCode: z.string().trim().max(64, "學號過長").optional().or(z.literal("")),
  name: z.string().trim().min(1, "姓名必填").max(MAX_NAME_LENGTH, "姓名過長"),
  googleEmail: z
    .string()
    .trim()
    .max(254, "Google Email 過長")
    .email("Google Email 格式不符")
    .optional()
    .or(z.literal(""))
})

export const sessionCreateSchema = z.object({
  officialStartTime: z.string().datetime({ offset: true }),
  autoExpireMinutes: z
    .number()
    .int()
    .positive()
    .max(24 * 60)
    .optional()
    .nullable(),
  qrCodeValiditySeconds: z.number().int().min(5).max(60).default(15),
  gracePeriodSeconds: z.number().int().positive().max(120).default(5)
})

// Resolve the official start on the server under the course lock.
export const quickSessionSchema = sessionCreateSchema.omit({ officialStartTime: true }).extend({
  autoExpireMinutes: z.number().int().min(1).max(1440)
})
export const openSessionSchema = z.union([
  sessionCreateSchema,
  quickSessionSchema.extend({ today: z.literal(true) }).strict()
])
const grantId = z.string().min(1).max(MAX_ID_LENGTH)
export const handoffSchema = z.discriminatedUnion("action", [
  quickSessionSchema
    .extend({
      action: z.literal("grant"),
      courseId: grantId,
      email: z.string().trim().max(254).email()
    })
    .strict(),
  z.object({ action: z.literal("revoke"), id: grantId }).strict(),
  z.object({ action: z.literal("start"), id: grantId }).strict()
])
export const sessionSettingsPatchSchema = z.object({
  qrCodeValiditySeconds: z.number().int().min(5).max(60)
})

export const roleSchema = z.object({ role: z.enum(["admin", "user", "student"]) })

// Admin-managed granular permissions: `permissions` holds per-key overrides
// (true/false set an override, null clears it back to the role default, absent
// keys stay unchanged); `courseIds` is the full granted-course list and
// `restricted` toggles the course-access restriction itself (restricted with an
// empty list means the user can access no course at all; when omitted, the
// restriction defaults to "the list is non-empty").
export const userPermissionsSchema = z.object({
  permissions: z.partialRecord(z.enum(PERMISSION_KEYS), z.boolean().nullable()),
  courseIds: z
    .array(z.string().min(1).max(MAX_ID_LENGTH, "課程 ID 過長"))
    .max(1000, "課程數量過多"),
  restricted: z.boolean().optional()
})
export const attendanceSchema = z.object({
  token: z.string().min(1).max(512, "Token 過長"),
  sessionId: z.string().min(1).max(MAX_ID_LENGTH, "Session ID 過長")
})
export const leaveSchema = z.object({
  studentId: z.string().min(1).max(MAX_ID_LENGTH, "學生 ID 過長"),
  sessionId: z.string().min(1).max(MAX_ID_LENGTH, "Session ID 過長"),
  reason: z.string().trim().min(1).max(MAX_REASON_LENGTH, "原因過長")
})
export const manualAttendanceSchema = z.object({
  status: z.enum(["on_time", "late", "leave", "absent"]),
  studentId: z.string().max(MAX_ID_LENGTH, "學生 ID 過長").optional(),
  sessionId: z.string().max(MAX_ID_LENGTH, "Session ID 過長").optional(),
  reason: z.string().trim().min(1).max(MAX_REASON_LENGTH, "原因過長")
})

export const allowedEmailDomainsSchema = z.object({
  domains: z
    .array(
      z.object({
        domain: z.string().trim().min(1).max(253, "網域過長"),
        note: z.string().trim().max(MAX_REASON_LENGTH, "備註過長").optional().nullable()
      })
    )
    .max(200, "網域規則數量過多")
})

export const connectionAccessRulesSchema = z.object({
  rules: z
    .array(
      z.object({
        action: z.enum(["allow", "block"]),
        targetType: z.enum(["country", "ip", "asn"]),
        value: z.string().trim().min(1).max(255, "規則值過長"),
        note: z.string().trim().max(MAX_REASON_LENGTH, "備註過長").optional().nullable(),
        enabled: z.boolean().default(true)
      })
    )
    .max(500, "連線規則數量過多")
})

export const ragicSyncSchema = z
  .object({
    scope: z.enum(["session", "failed", "course", "range"]).default("failed"),
    sessionId: z.string().trim().max(MAX_ID_LENGTH).optional(),
    courseId: z.string().trim().max(MAX_ID_LENGTH).optional(),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "開始日期格式錯誤")
      .optional(),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "結束日期格式錯誤")
      .optional()
  })
  .superRefine((data, context) => {
    if (data.scope === "session" && !data.sessionId) {
      context.addIssue({ code: "custom", path: ["sessionId"], message: "請提供 Session ID" })
    }
    if (data.scope === "course" && !data.courseId) {
      context.addIssue({ code: "custom", path: ["courseId"], message: "請提供 Course ID" })
    }
    if (data.scope === "range" && (!data.startDate || !data.endDate)) {
      context.addIssue({
        code: "custom",
        path: ["startDate"],
        message: "指定日期範圍需要開始日期與結束日期"
      })
    }
    if (data.startDate && data.endDate && data.startDate > data.endDate) {
      context.addIssue({ code: "custom", path: ["endDate"], message: "結束日期不可早於開始日期" })
    }
  })
