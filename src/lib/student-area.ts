import { normalizeEmail } from "@/lib/email"
import { prisma } from "@/lib/prisma"

/**
 * 學生專區（(student) route group）的身分解析。
 *
 * 背景：簽到（POST /api/attendance）與歷史紀錄的資料查詢認的是「綁定」
 * ——Student.userId 或 Student.googleEmail 對應到登入帳號——而不是帳號
 * 的 role 標籤。舊版學生專區 layout 只以 role === "student" 把關，導致
 * 已綁定學生身分、但帳號 role 仍是 user／admin 的帳號（早期建立的帳號、
 * 管理員建立或升權的帳號；resolveSignInRole 會保留既有 role 不覆寫）
 * 簽到成功後點「查看歷史點名紀錄」仍被導回登入頁，且重新登入也無法
 * 解決。此模組把「綁定查詢」收斂為單一實作，讓入口守衛與資料查詢
 * 使用完全相同的身分定義。
 */

export interface BoundStudentIdentity {
  userId?: string | null
  email?: string | null
}

/**
 * 解析登入帳號綁定的學生紀錄 id（僅選取 id，不載入其他欄位）。
 *
 * 綁定優先序與既有先例一致（/api/checkin/sessions/[id]、歷史紀錄頁）：
 * 先以 googleEmail 對應（正規化後不分大小寫比對），找不到再以 userId
 * 對應。兩者皆無對應時回傳 null。
 */
export async function resolveBoundStudentId(
  identity: BoundStudentIdentity
): Promise<string | null> {
  const email = normalizeEmail(identity.email)
  if (email) {
    const byEmail = await prisma.student.findFirst({
      where: { googleEmail: { equals: email, mode: "insensitive" } },
      select: { id: true }
    })
    if (byEmail) return byEmail.id
  }
  if (identity.userId) {
    const byUserId = await prisma.student.findFirst({
      where: { userId: identity.userId },
      select: { id: true }
    })
    if (byUserId) return byUserId.id
  }
  return null
}

export interface StudentAreaSessionLike {
  user?: {
    id?: string | null
    email?: string | null
    role?: string | null
  } | null
}

/**
 * 學生專區入口守衛：已登入，且符合下列任一條件即可進入——
 * - 帳號 role 為 student（維持既有語意：即使尚未綁定學生資料，也可
 *   進入並看到「尚未綁定」提示）；或
 * - 帳號已綁定學生紀錄（與簽到所信任的身分相同），不限 role。
 *
 * 未登入、或兩者皆不符合（例如沒有學生綁定的工作人員帳號）回傳
 * false。注意：進入專區不代表能看到任何他人資料——專區內所有頁面
 * 的查詢仍只以綁定學生本人的 id 為範圍。
 */
export async function canEnterStudentArea(
  session: StudentAreaSessionLike | null | undefined
): Promise<boolean> {
  if (!session?.user) return false
  if (session.user.role === "student") return true
  return (
    (await resolveBoundStudentId({ userId: session.user.id, email: session.user.email })) !== null
  )
}
