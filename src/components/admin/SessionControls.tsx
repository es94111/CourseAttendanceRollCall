"use client"

import { useRouter } from "next/navigation"
import { useEffect, useState, useTransition } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"
import { formatDateTimeForLocale } from "@/lib/i18n"
import { type LiveCounts, rollCallSummary } from "@/lib/rollcall-summary"
import { attendanceStatusLabel, sessionStatusLabel } from "@/lib/status-label"

interface Counts extends LiveCounts {
  latest?: {
    studentName: string
    studentCode: string | null
    status: string
    attendedAt: string | null
  } | null
}

export function SessionControls({
  sessionId,
  initialStatus,
  initialCounts,
  initialQrCodeValiditySeconds,
  sessionOpenedAt,
  autoExpireMinutes,
  canClose = true,
  canReopen = true,
  canVoid = true,
  canUpdateSettings = true
}: {
  sessionId: string
  initialStatus: string
  initialCounts: Counts
  initialQrCodeValiditySeconds: number
  sessionOpenedAt: string
  autoExpireMinutes: number | null
  canClose?: boolean
  canReopen?: boolean
  canVoid?: boolean
  canUpdateSettings?: boolean
}) {
  const router = useRouter()
  const { locale, t, apiErrorMessage } = usePreferences()
  const { showToast } = useToast()
  const [status, setStatus] = useState(initialStatus)
  const [counts, setCounts] = useState(initialCounts)
  // 補登與請假會觸發 router.refresh()，已結束的場次不再有 SSE 更新。
  useEffect(() => {
    setCounts(initialCounts)
  }, [initialCounts])
  useEffect(() => {
    setStatus(initialStatus)
  }, [initialStatus])
  const [error, setError] = useState("")
  const [closeOpen, setCloseOpen] = useState(false)
  const [voidOpen, setVoidOpen] = useState(false)
  const [voidReason, setVoidReason] = useState("")
  const [reopenOpen, setReopenOpen] = useState(false)
  const [qrCodeValiditySeconds, setQrCodeValiditySeconds] = useState(
    String(initialQrCodeValiditySeconds)
  )
  const [isUpdatingSettings, setIsUpdatingSettings] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [isPending, startTransition] = useTransition()

  useEffect(() => {
    if (status !== "active") return
    const source = new EventSource(`/api/sessions/${sessionId}/stream`)
    source.addEventListener("attendance_count", (event) => {
      setCounts(JSON.parse((event as MessageEvent).data))
    })
    source.addEventListener("session_status_changed", (event) => {
      const data = JSON.parse((event as MessageEvent).data)
      setStatus(data.newStatus)
      source.close()
      startTransition(() => router.refresh())
    })
    return () => source.close()
  }, [router, sessionId, status])

  useEffect(() => {
    if (status !== "active" || !autoExpireMinutes) return
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [autoExpireMinutes, status])

  async function post(path: string, body?: unknown) {
    setError("")
    const response = await fetch(path, {
      method: "POST",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      setError(apiErrorMessage(payload, "操作失敗", "The action failed"))
      return false
    }
    startTransition(() => router.refresh())
    return true
  }

  async function updateQrCodeValidity() {
    const nextValue = Number(qrCodeValiditySeconds)
    setError("")
    if (!Number.isFinite(nextValue) || nextValue < 5) {
      setError(t("QR Code 有效秒數必須至少 5 秒", "QR code validity must be at least 5 seconds"))
      return
    }
    setIsUpdatingSettings(true)
    const response = await fetch(`/api/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ qrCodeValiditySeconds: nextValue })
    })
    const payload = await response.json().catch(() => ({}))
    setIsUpdatingSettings(false)
    if (!response.ok) {
      setError(
        apiErrorMessage(
          payload,
          "更新 QR Code 有效秒數失敗",
          "Failed to update the QR code validity"
        )
      )
      return
    }
    showToast(t("QR Code 有效秒數已更新", "QR code validity updated"), "success")
    startTransition(() => router.refresh())
  }

  async function closeSession() {
    const ok = await post(`/api/sessions/${sessionId}/close`)
    if (!ok) return
    setStatus("closed")
    setCloseOpen(false)
    showToast(t("點名已關閉", "Roll call closed"), "success")
  }

  async function voidSession() {
    const reason = voidReason.trim()
    if (!reason) return
    const ok = await post(`/api/sessions/${sessionId}/void`, { reason })
    if (!ok) return
    setStatus("voided")
    setVoidOpen(false)
    setVoidReason("")
    showToast(t("Session 已作廢", "Session voided"), "success")
  }

  async function reopenSession() {
    const ok = await post(`/api/sessions/${sessionId}/reopen`)
    if (!ok) return
    setStatus("active")
    setReopenOpen(false)
    showToast(t("點名已重新開啟", "Roll call reopened"), "success")
  }

  const finished = status !== "active"
  const { present, remaining, percent: attendancePct } = rollCallSummary(counts)
  const autoCloseAt = autoExpireMinutes
    ? new Date(new Date(sessionOpenedAt).getTime() + autoExpireMinutes * 60_000)
    : null
  const remainingCloseSeconds = autoCloseAt
    ? Math.max(0, Math.ceil((autoCloseAt.getTime() - now) / 1000))
    : null
  const closeCountdownText =
    remainingCloseSeconds === null
      ? t("未設定", "Not set")
      : `${Math.floor(remainingCloseSeconds / 60)
          .toString()
          .padStart(2, "0")}:${(remainingCloseSeconds % 60).toString().padStart(2, "0")}`

  return (
    <section className={`panel ${finished ? "session-ended" : ""}`}>
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-2">
            <h2 style={{ margin: 0 }}>{t("即時點名狀態", "Live roll-call status")}</h2>
            <span className={`badge ${status === "active" ? "active" : status}`}>
              {status === "active" && <span className="dot" aria-hidden />}
              {sessionStatusLabel(status, locale)}
            </span>
          </div>

          {finished && (
            <p className="text-muted" style={{ marginBottom: 8, fontSize: "0.875rem" }}>
              {status === "closed"
                ? t(
                    "本次 Session 已關閉，QR Code 已停用。",
                    "This session is closed. The QR code is disabled."
                  )
                : status === "voided"
                  ? t(
                      "本次 Session 已作廢，QR Code 已停用。",
                      "This session is voided. The QR code is disabled."
                    )
                  : t(
                      "本次 Session 已結束，QR Code 已停用。",
                      "This session has ended. The QR code is disabled."
                    )}
            </p>
          )}
        </div>

        <div className="flex gap-2 flex-wrap">
          {canClose && (
            <button
              className="btn secondary"
              type="button"
              disabled={isPending || status !== "active"}
              onClick={() => setCloseOpen(true)}
            >
              {t("關閉點名", "Close roll call")}
            </button>
          )}
          {canReopen && (status === "closed" || status === "expired") && (
            <button
              className="btn"
              type="button"
              disabled={isPending}
              onClick={() => setReopenOpen(true)}
            >
              {t("重新開啟點名", "Reopen roll call")}
            </button>
          )}
          {canVoid && (
            <button
              className="btn danger"
              type="button"
              disabled={isPending || status !== "closed"}
              onClick={() => setVoidOpen(true)}
            >
              {t("作廢 Session", "Void session")}
            </button>
          )}
        </div>
      </div>

      {/* Stats */}
      <div className="stat-grid compact" style={{ marginTop: 16 }}>
        <div className="stat-card">
          <span>{t("實到", "Present")}</span>
          <strong>
            {present}
            <span style={{ fontSize: "1rem", color: "var(--color-text-muted)", fontWeight: 500 }}>
              {" "}
              / {counts.enrolledCount}
            </span>
          </strong>
        </div>
        <div className="stat-card">
          <span>{attendanceStatusLabel("on_time", locale)}</span>
          <strong style={{ color: "var(--color-success)" }}>{counts.onTimeCount}</strong>
        </div>
        <div className="stat-card">
          <span>{attendanceStatusLabel("late", locale)}</span>
          <strong style={{ color: "var(--color-warning)" }}>{counts.lateCount}</strong>
        </div>
        <div className="stat-card">
          <span>{t("出席率", "Attendance")}</span>
          <strong>
            {attendancePct}
            <span style={{ fontSize: "1rem", color: "var(--color-text-muted)", fontWeight: 500 }}>
              %
            </span>
          </strong>
        </div>
        <div className="stat-card">
          <span>{finished ? t("點名狀態", "Roll-call status") : t("距離關閉", "Closes in")}</span>
          <strong
            className="tabular"
            style={{
              color:
                remainingCloseSeconds !== null && remainingCloseSeconds <= 60 && !finished
                  ? "var(--color-accent)"
                  : "var(--color-primary-900)"
            }}
          >
            {finished ? t("已結束", "Ended") : closeCountdownText}
          </strong>
        </div>
      </div>

      {!finished && (
        <p className="text-muted text-sm" style={{ marginTop: 10, marginBottom: 0 }}>
          {autoCloseAt
            ? t(
                `此點名將於 ${formatDateTimeForLocale(autoCloseAt, locale)} 自動關閉。`,
                `This roll call closes automatically at ${formatDateTimeForLocale(autoCloseAt, locale)}.`
              )
            : t(
                "此點名未設定自動關閉時間，需由管理員手動關閉。",
                "No auto-close time is set. An administrator must close this roll call manually."
              )}
        </p>
      )}

      <div className="roll-legend">
        <span>
          {t("請假", "Excused")} {counts.leaveCount}
        </span>
        <span>
          {t("缺席", "Absent")} {counts.absentCount}
        </span>
        <span>
          {finished ? t("待核對", "To review") : t("未簽到", "Pending")} {remaining}
        </span>
      </div>
      <div
        className="mt-3 h-2 w-full rounded-full overflow-hidden"
        style={{ background: "var(--color-primary-100)" }}
        role="progressbar"
        aria-valuenow={attendancePct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t(`出席率 ${attendancePct}%`, `Attendance ${attendancePct}%`)}
      >
        <div style={{ display: "flex", height: "100%" }}>
          {Object.entries({
            onTime: counts.onTimeCount,
            late: counts.lateCount,
            leave: counts.leaveCount,
            absent: counts.absentCount,
            pending: remaining
          }).map(([key, n]) => (
            <span className={`roll-segment roll-${key}`} key={key} style={{ flex: n }} />
          ))}
        </div>
      </div>

      {/* Latest checkin */}
      {counts.latest && (
        <div
          className="mt-4 flex items-center gap-3 px-3 py-2 rounded-lg border"
          style={{
            background: "var(--color-primary-50)",
            borderColor: "var(--color-primary-200)"
          }}
        >
          <span
            className="inline-grid place-items-center w-8 h-8 rounded-full shrink-0"
            style={{ background: "var(--color-success-soft)", color: "var(--color-success-text)" }}
            aria-hidden
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M20 6L9 17l-5-5" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm" style={{ color: "var(--color-text)" }}>
              <strong>{counts.latest.studentName}</strong>
              <span className="text-muted" style={{ marginLeft: 6, fontSize: "0.8125rem" }}>
                {counts.latest.studentCode ?? "-"}
              </span>
            </div>
            {counts.latest.attendedAt && (
              <div className="text-muted text-xs tabular">
                {formatDateTimeForLocale(counts.latest.attendedAt, locale)}
              </div>
            )}
          </div>
          <span className={`badge ${counts.latest.status}`}>
            {attendanceStatusLabel(counts.latest.status, locale)}
          </span>
        </div>
      )}

      {/* QR validity settings */}
      {canUpdateSettings && (
        <div className="mt-5 pt-4 border-t" style={{ borderColor: "var(--color-border)" }}>
          <div className="flex items-end gap-3 flex-wrap">
            <div className="field" style={{ marginBottom: 0, flex: "1 1 200px", minWidth: 0 }}>
              <label htmlFor="qr-validity-seconds">
                {t("QR Code 有效秒數", "QR code validity (seconds)")}
              </label>
              <input
                id="qr-validity-seconds"
                type="number"
                min={5}
                value={qrCodeValiditySeconds}
                disabled={finished || isUpdatingSettings}
                onChange={(event) => setQrCodeValiditySeconds(event.target.value)}
              />
              <span className="hint">
                {t(
                  "最少 5 秒，數字越小防作弊性越高",
                  "Minimum 5 seconds. Smaller values make cheating harder"
                )}
              </span>
            </div>
            <button
              className="btn secondary"
              type="button"
              disabled={finished || isUpdatingSettings}
              onClick={updateQrCodeValidity}
            >
              {isUpdatingSettings ? t("更新中…", "Updating…") : t("更新秒數", "Update seconds")}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="status-card error" role="alert">
          <strong>{t("無法完成操作", "Could not complete the action")}</strong>
          <p style={{ margin: 0 }}>{error}</p>
        </div>
      )}

      <Dialog
        title={t("關閉點名", "Close roll call")}
        open={closeOpen}
        onClose={() => setCloseOpen(false)}
      >
        <p>
          {t(
            "關閉後學生將無法再使用目前 QR Code 點名。確定要關閉本次點名？",
            "After closing, students can no longer check in with the current QR code. Close this roll call?"
          )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setCloseOpen(false)}
          >
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" disabled={isPending} onClick={closeSession}>
            {t("確認關閉", "Close")}
          </button>
        </div>
      </Dialog>

      <Dialog
        title={t("重新開啟點名", "Reopen roll call")}
        open={reopenOpen}
        onClose={() => setReopenOpen(false)}
      >
        <p>
          {t(
            "重新開啟後 QR Code 會重新輪換，學生可再次掃描完成點名。",
            "After reopening, the QR code rotates again and students can scan it to check in."
          )}
          {status === "expired" &&
            t(
              " 此 Session 原本因逾時自動關閉，重新開啟後將不再自動關閉，需由管理員手動關閉。",
              " This session was closed automatically when it timed out. After reopening it will not close automatically, so an administrator must close it."
            )}
        </p>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setReopenOpen(false)}
          >
            {t("取消", "Cancel")}
          </button>
          <button className="btn" type="button" disabled={isPending} onClick={reopenSession}>
            {t("確認重新開啟", "Reopen")}
          </button>
        </div>
      </Dialog>

      <Dialog
        title={t("作廢 Session", "Void session")}
        open={voidOpen}
        onClose={() => setVoidOpen(false)}
      >
        <p className="text-muted" style={{ marginTop: 0 }}>
          {t(
            "作廢後此次點名結果將標記為無效，請填寫原因供稽核追蹤。",
            "Voiding marks this roll call's results as invalid. Please give a reason for the audit trail."
          )}
        </p>
        <div className="field">
          <label htmlFor="void-reason">{t("作廢原因", "Reason for voiding")}</label>
          <textarea
            id="void-reason"
            value={voidReason}
            onChange={(event) => setVoidReason(event.target.value)}
            rows={4}
            placeholder={t(
              "例：系統異常導致部分學生無法點名",
              "e.g. A system issue prevented some students from checking in"
            )}
          />
        </div>
        <div className="toolbar dialog-actions">
          <button
            className="btn secondary"
            type="button"
            disabled={isPending}
            onClick={() => setVoidOpen(false)}
          >
            {t("取消", "Cancel")}
          </button>
          <button
            className="btn danger"
            type="button"
            disabled={isPending || !voidReason.trim()}
            onClick={voidSession}
          >
            {t("確認作廢", "Void")}
          </button>
        </div>
      </Dialog>
    </section>
  )
}
