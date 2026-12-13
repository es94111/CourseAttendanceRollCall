import { courseAccessError, error, handleRouteError, json, requirePermission } from "@/lib/api"
import { prisma } from "@/lib/prisma"
import { createRateLimiter } from "@/lib/rate-limit"
import { escapeLikePattern } from "@/lib/student-scope"

// 「加入既有學生」用的跨課程搜尋。
//
// 名冊平時只顯示操作者可管理課程的學生；要把其他課程的既有學生加進來時，才透過
// 這裡以姓名或學號查詢。為了不讓搜尋變成另一份完整名冊：
// - 只有具備 student_create 且可存取該課程的人能查。
// - 單字採完整比對，每次最多回傳 20 筆，不提供翻頁。
// - 只回傳姓名與學號（以及加入課程時要用的學生 ID），不含 Email 與綁定狀態。
// - 每個帳號每分鐘的查詢次數有上限。
const MAX_QUERY_LENGTH = 64
const RESULT_LIMIT = 20
const SEARCH_BUDGET = { limit: 60, windowMs: 60_000 }
const searchLimiter = createRateLimiter()

// 僅供測試重置狀態，正式流程不應呼叫。
export function resetStudentSearchLimit() {
  searchLimiter.reset()
}

export async function GET(request: Request, props: any) {
  const params = await props.params
  const guard = await requirePermission("student_create", "GET")
  if ("response" in guard) return guard.response
  const accessError = courseAccessError(guard.user, params.id)
  if (accessError) return accessError
  const meta = {
    path: "/api/courses/[id]/students/search",
    method: "GET",
    userId: guard.user.id,
    userEmail: guard.user.email ?? undefined,
    courseId: params.id
  }
  if (!searchLimiter.check(guard.user.id, SEARCH_BUDGET).allowed) {
    return error("搜尋過於頻繁，請稍後再試", 429, { ...meta, code: "RATE_LIMITED" })
  }
  const query = (new URL(request.url).searchParams.get("q") ?? "").trim()
  if (!query || query.length > MAX_QUERY_LENGTH) {
    return error("請輸入 1 到 64 個字的姓名或學號", 400, { ...meta, code: "VALIDATION_ERROR" })
  }
  try {
    // 單字採完整比對（equals）：不要對它套 LIKE 跳脫（B Low-6）——
    // escapeLikePattern 會把查詢裡的 %、_、\ 前面加上反斜線，equals
    // 不走 LIKE，跳脫後的字串反而查不到原本的姓名／學號（例如學號含
    // 底線時）。只有多字 contains（走 LIKE）才需要跳脫。
    const filter =
      Array.from(query).length === 1
        ? { equals: query, mode: "insensitive" as const }
        : { contains: escapeLikePattern(query), mode: "insensitive" as const }
    const rows = await prisma.student.findMany({
      where: {
        enrollments: { none: { courseId: params.id } },
        OR: [{ name: filter }, { studentCode: filter }]
      },
      select: { id: true, studentCode: true, name: true },
      orderBy: [{ studentCode: "asc" }, { name: "asc" }, { id: "asc" }],
      take: RESULT_LIMIT + 1
    })
    return json({
      results: rows.slice(0, RESULT_LIMIT),
      hasMore: rows.length > RESULT_LIMIT
    })
  } catch (cause) {
    return handleRouteError(cause, meta)
  }
}
