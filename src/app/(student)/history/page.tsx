import Link from "next/link"
import { PageHeader } from "@/components/shared/PageHeader"
import {
  AttendanceHistoryList,
  PerfectAttendanceCelebration
} from "@/components/student/AttendanceHistory"
import {
  buildHistoryEntries,
  HISTORY_RECORD_LIMIT,
  summarizeHistoryGroups
} from "@/lib/attendance-history"
import { auth } from "@/lib/auth"
import { normalizeEmail } from "@/lib/email"
import { formatDateTimeForLocale } from "@/lib/i18n"
import { getPreferences } from "@/lib/i18n-server"
import { prisma } from "@/lib/prisma"
import { attendanceStatusLabel } from "@/lib/status-label"

/**
 * 學生歷史點名紀錄（僅本人）。
 *
 * 安全設計：
 * - 身分一律由伺服器 session 推導（先以登入 Email 對應學生綁定、再以
 *   userId 對應，與 /api/checkin/sessions/[id] 的既有先例一致），
 *   不接受任何 client 傳入的 studentId／courseId，URL 也不含識別資訊。
 * - 查詢只選取狀態與時間欄位，清單每筆只顯示「時間＋出席狀態」，
 *   不含課程名稱、場次或紀錄識別碼。
 * - 作廢（voided）場次的紀錄一律排除，與 calculateStats 的既有規則
 *   一致：被作廢的點名不列入清單、也不影響全勤判斷。
 * - 全勤判斷以全部紀錄的 groupBy 計數為準，不受顯示上限影響；
 *   顯示上限在「顯示時間」排序後才套用（重開舊場次的新簽到以其
 *   簽到時間排序，不會因場次開始時間較舊而被上限漏掉）。
 * - (student) layout 已限制僅 student 角色可進入；未綁定學生資料的
 *   帳號只會看到未綁定提示，不會取得任何人的紀錄。
 */
export default async function AttendanceHistoryPage() {
  const session = await auth()
  const { locale, t } = await getPreferences()

  const email = normalizeEmail(session?.user.email)
  let student = email
    ? await prisma.student.findFirst({
        where: { googleEmail: { equals: email, mode: "insensitive" } },
        select: { id: true }
      })
    : null
  if (!student && session?.user.id) {
    student = await prisma.student.findFirst({
      where: { userId: session.user.id },
      select: { id: true }
    })
  }

  const header = (
    <PageHeader
      eyebrow={t("學生專區", "Student area")}
      title={t("歷史點名紀錄", "Attendance history")}
      description={t(
        "這裡只顯示你自己的點名紀錄，每筆包含點名時間與出席狀態。",
        "Only your own attendance records are shown here, each with its time and status."
      )}
    />
  )
  const backLink = (
    <p style={{ marginTop: 16 }}>
      <Link href="/my-attendance" className="btn secondary">
        {t("返回我的出席記錄", "Back to my attendance")}
      </Link>
    </p>
  )

  if (!student) {
    return (
      <main className="shell">
        {header}
        <div className="empty-state">
          <span className="empty-icon" aria-hidden>
            ○
          </span>
          <h2>{t("尚未綁定學生資料", "No student record is linked yet")}</h2>
          <p>
            {t(
              "你的登入帳號尚未與學生名單綁定，因此沒有可顯示的點名紀錄。請向課程管理員確認綁定的 Google 帳號。",
              "Your sign-in account is not linked to a student record yet, so there are no attendance records to show. Please ask the course administrator to check the linked Google account."
            )}
          </p>
        </div>
        {backLink}
      </main>
    )
  }

  // 作廢場次的紀錄不計入：清單與彙總共用同一過濾條件。
  const recordScope = {
    studentId: student.id,
    session: { status: { not: "voided" as const } }
  }
  const [records, groups] = await Promise.all([
    prisma.attendanceRecord.findMany({
      where: recordScope,
      orderBy: [{ session: { officialStartTime: "desc" } }, { createdAt: "desc" }],
      select: {
        status: true,
        attendedAt: true,
        createdAt: true,
        session: { select: { officialStartTime: true } }
      }
    }),
    prisma.attendanceRecord.groupBy({
      by: ["status"],
      where: recordScope,
      _count: { _all: true }
    })
  ])

  const { total, isPerfect } = summarizeHistoryGroups(
    groups.map((group) => ({ status: group.status, count: group._count._all }))
  )
  const entries = buildHistoryEntries(
    records.map((record) => ({
      status: record.status,
      attendedAt: record.attendedAt,
      createdAt: record.createdAt,
      sessionStart: record.session.officialStartTime
    }))
  )
    .slice(0, HISTORY_RECORD_LIMIT)
    .map((entry) => ({
      timeText: formatDateTimeForLocale(entry.time, locale) ?? "-",
      status: entry.status,
      statusLabel: attendanceStatusLabel(entry.status, locale)
    }))
  const truncated = total > entries.length

  return (
    <main className="shell">
      {header}
      {total === 0 ? (
        <div className="empty-state">
          <span className="empty-icon" aria-hidden>
            ○
          </span>
          <h2>{t("尚無點名紀錄", "No attendance records yet")}</h2>
          <p>
            {t(
              "完成第一次點名後，你的歷史紀錄會顯示在這裡。",
              "Your attendance history will appear here after your first check-in."
            )}
          </p>
        </div>
      ) : (
        <>
          {isPerfect ? (
            <PerfectAttendanceCelebration
              headline={t("完美全勤！", "Perfect attendance!")}
              message={t(
                `截至目前共 ${total} 筆點名紀錄，全部準時出席——這份自律太了不起了，請繼續保持！`,
                `All ${total} of your attendance records so far are on time. That kind of consistency is amazing — keep it up!`
              )}
              announcement={t(
                `完美全勤：共 ${total} 筆點名紀錄，全部準時出席。`,
                `Perfect attendance: all ${total} records are on time.`
              )}
            />
          ) : (
            <p className="history-summary text-muted">
              {t(
                `共 ${total} 筆點名紀錄。繼續加油，每一次準時都是進步！`,
                `${total} attendance records in total. Keep going — every on-time arrival counts!`
              )}
            </p>
          )}
          <AttendanceHistoryList
            entries={entries}
            timeHeading={t("時間", "Time")}
            statusHeading={t("出席狀態", "Status")}
            truncatedNote={
              truncated
                ? t(
                    `僅顯示最近 ${entries.length} 筆紀錄。`,
                    `Showing only the most recent ${entries.length} records.`
                  )
                : null
            }
          />
        </>
      )}
      {backLink}
    </main>
  )
}
