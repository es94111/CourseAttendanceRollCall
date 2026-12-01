import { CheckinCelebration } from "@/components/student/CheckinCelebration"

/**
 * 學生歷史點名紀錄的呈現元件（純顯示，無狀態）。
 * 每筆紀錄只渲染「時間＋出席狀態」兩項資訊；props 由 server component
 * 在伺服器端以 session 身分查得並格式化，不含任何識別欄位。
 */

export interface HistoryEntryView {
  timeText: string
  status: string
  statusLabel: string
}

export function PerfectAttendanceCelebration({
  headline,
  message,
  announcement
}: {
  headline: string
  message: string
  announcement: string
}) {
  return (
    <section className="panel history-celebration">
      <CheckinCelebration />
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      <div className="history-trophy-stage" aria-hidden="true">
        <div className="history-trophy-in">
          <div className="history-trophy-sway">
            <svg
              className="history-trophy"
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
              <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
              <path d="M4 22h16" />
              <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
              <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
              <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
              <path
                className="check-draw"
                d="m9 9.5 2 2 4-4"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      </div>
      <h2 className="history-celebration-title">{headline}</h2>
      <p className="history-celebration-message">{message}</p>
    </section>
  )
}

export function AttendanceHistoryList({
  entries,
  timeHeading,
  statusHeading,
  truncatedNote
}: {
  entries: HistoryEntryView[]
  timeHeading: string
  statusHeading: string
  truncatedNote: string | null
}) {
  // 清單為伺服器渲染的靜態內容；key 由時間＋狀態＋同值出現序推導，
  // 不使用任何紀錄識別碼（識別資訊不進 DOM）。
  const seen = new Map<string, number>()
  const keyedEntries = entries.map((entry, index) => {
    const base = `${entry.timeText}|${entry.status}`
    const occurrence = seen.get(base) ?? 0
    seen.set(base, occurrence + 1)
    return { entry, index, key: `${base}|${occurrence}` }
  })
  return (
    <section className="panel history-panel">
      <div className="history-row history-head" aria-hidden="true">
        <span>{timeHeading}</span>
        <span>{statusHeading}</span>
      </div>
      <ul className="history-list">
        {keyedEntries.map(({ entry, index, key }) => (
          <li
            key={key}
            className="history-row history-item"
            style={{ animationDelay: `${Math.min(index, 12) * 45}ms` }}
          >
            <span className="history-time tabular">{entry.timeText}</span>
            <span className={`badge ${entry.status}`}>{entry.statusLabel}</span>
          </li>
        ))}
      </ul>
      {truncatedNote && <p className="history-truncated text-muted">{truncatedNote}</p>}
    </section>
  )
}
