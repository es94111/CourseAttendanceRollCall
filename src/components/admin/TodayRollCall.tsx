"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useState, useTransition } from "react"
import { loadSavedAdvancedSettings } from "@/components/admin/OpenSessionForm"
import { RollCallSettings } from "@/components/admin/RollCallSettings"
import { TestRollCall } from "@/components/admin/TestRollCall"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"
import { defaultPresets, type Presets, readPresets } from "@/lib/quick-rollcall"

interface Course {
  id: string
  name: string
  startTime: string
  endTime: string
  lateThresholdMinutes: number
  enrolled: number
  liveId: string | null
  grant: { id: string; email: string; minutes: number } | null
}
type Access = { account: string; isAdmin: boolean; canEdit: boolean }

export function TodayRollCall({ courses, ...access }: Access & { courses: Course[] }) {
  const { t } = usePreferences()
  const [tests, setTests] = useState<number[]>([])
  return (
    <section className="roll-today" aria-label={t("今日課程", "Today’s courses")}>
      <div className="roll-grid">
        {courses.map((course) => (
          <RollCard key={course.id} course={course} {...access} />
        ))}
        {tests.map((number) => (
          <RollCard key={`lab-${number}`} testNumber={number} {...access} />
        ))}
      </div>
      <button
        type="button"
        className="btn secondary"
        onClick={() => setTests((list) => [...list, list.length + 1])}
      >
        ＋ {t("新增測試課程", "Add a test course")}
      </button>
    </section>
  )
}

function RollCard({
  course,
  testNumber,
  account,
  isAdmin,
  canEdit
}: Access & { course?: Course; testNumber?: number }) {
  const { t, apiErrorMessage } = usePreferences()
  const { showToast } = useToast()
  const router = useRouter()
  const [busy, startTransition] = useTransition()
  const [dialog, setDialog] = useState<"settings" | "grant" | null>(null)
  const [locked, setLocked] = useState(false)
  const [ready, setReady] = useState(false)
  const [prefs, setPrefs] = useState(defaultPresets)
  const [duration, setDuration] = useState(10)
  const storage = `rollcall:quick:v1:${account}:${course ? `course:${course.id}` : `test:${testNumber}`}`
  const config = course
    ? { ...prefs, startTime: course.startTime, lateThresholdMinutes: course.lateThresholdMinutes }
    : prefs
  const grant = course?.grant
  const liveId = course?.liveId
  const minutes = grant?.minutes ?? duration
  const editable = !locked && !liveId && !grant
  useEffect(() => {
    const saved = readPresets(storage)
    setPrefs(saved)
    setDuration(saved.minutes)
    setReady(true)
  }, [storage])
  function apply(next: Presets) {
    setPrefs(next)
    setDuration(next.minutes)
    setDialog(null)
    try {
      localStorage.setItem(storage, JSON.stringify(next))
      showToast(t("已儲存點名設定", "Roll call settings saved"), "success")
    } catch {
      showToast(
        t(
          "瀏覽器無法記住快捷選項，這次仍可使用。",
          "This browser could not remember the presets. They apply for now."
        ),
        "info"
      )
    }
  }
  function submit(
    action: "open" | "grant" | "revoke" | "save",
    values?: { email?: string; settings?: Presets }
  ) {
    if (!course || busy) return
    const { id } = course
    const advanced = loadSavedAdvancedSettings(id)
    const timing = {
      autoExpireMinutes: minutes,
      qrCodeValiditySeconds: advanced?.qrCodeValiditySeconds ?? 15,
      gracePeriodSeconds: advanced?.gracePeriodSeconds ?? 5
    }
    const body =
      action === "open"
        ? { ...timing, today: true }
        : action === "grant"
          ? { action, courseId: id, email: values?.email, ...timing }
          : action === "revoke"
            ? { action, id: grant?.id }
            : {
                startTime: values?.settings?.startTime,
                lateThresholdMinutes: values?.settings?.lateThresholdMinutes
              }
    const url =
      action === "open"
        ? `/api/courses/${id}/sessions`
        : action === "save"
          ? `/api/courses/${id}`
          : "/api/rollcall-handoffs"
    startTransition(async () => {
      try {
        const response = await fetch(url, {
          method: action === "save" ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        })
        const result = await response.json()
        if (!response.ok) {
          showToast(
            apiErrorMessage(
              result,
              "操作失敗，請重新確認課程狀態。",
              "Action failed. Check course status."
            ),
            "error"
          )
          router.refresh()
          return
        }
        setDialog(null)
        if (action === "save" && values?.settings) apply(values.settings)
        if (action === "open") router.push(`/sessions/${result.id}`)
        if (action === "grant")
          showToast(
            t("已委託，請代開者登入查看任務。", "Assigned. Ask the delegate to sign in."),
            "success"
          )
        if (action === "revoke") showToast(t("已收回代開權限", "Assignment revoked"), "success")
        router.refresh()
      } catch {
        showToast(
          t(
            "連線中斷，請重新整理確認結果。",
            "Connection interrupted. Refresh to verify the result."
          ),
          "error"
        )
        router.refresh()
      }
    })
  }
  return (
    <article className={`roll-card ${course ? "" : "roll-test"}`}>
      <div className="roll-hero">
        <small>{course ? t("正式課程", "Course") : t("測試課程", "Test course")}</small>
        <h2>{course?.name ?? t(`測試課程 ${testNumber}`, `Test course ${testNumber}`)}</h2>
        <span>
          {config.startTime} · {course?.enrolled ?? 3} {t("人", "students")}
        </span>
      </div>
      <div className="roll-body">
        <div className="roll-row">
          <span>
            {t(
              `上課超過 ${config.lateThresholdMinutes} 分鐘算遲到`,
              `Late after ${config.lateThresholdMinutes} min`
            )}
          </span>
          {editable && (
            <button
              className="btn secondary"
              type="button"
              disabled={!ready || busy}
              onClick={() => setDialog("settings")}
            >
              {t("點名設定", "Settings")}
            </button>
          )}
        </div>
        {editable && (
          <div className="roll-actions">
            <span>{t("開放時長", "Open for")}</span>
            {prefs.slots.map((n) => (
              <button
                type="button"
                key={n}
                disabled={busy || !ready}
                className="btn secondary"
                aria-pressed={n === duration}
                onClick={() => setDuration(n)}
              >
                {n} {t("分", "min")}
              </button>
            ))}
          </div>
        )}
        {course ? (
          <>
            <div className="roll-actions">
              {liveId ? (
                <Link className="btn" href={`/sessions/${liveId}`}>
                  {t("查看進行中點名", "View live roll call")}
                </Link>
              ) : (
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !ready}
                  onClick={() => submit("open")}
                >
                  {grant
                    ? t("自行開場並取消委託", "Start and cancel assignment")
                    : t("開始點名", "Start roll call")}
                </button>
              )}
              {isAdmin && editable && (
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busy || !ready}
                  onClick={() => setDialog("grant")}
                >
                  {t("請人代開", "Delegate")}
                </button>
              )}
              {grant && (
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busy}
                  onClick={() => submit("revoke")}
                >
                  {t("收回權限", "Revoke")}
                </button>
              )}
            </div>
            {grant && (
              <p className="text-muted">
                {t(
                  `已委託 ${grant.email}，開放 ${minutes} 分鐘。收回後已開始的點名仍會繼續。`,
                  `Assigned to ${grant.email} for ${minutes} min. Revoking does not close an active roll call.`
                )}
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-muted">
              {t(
                "模擬名單只留在此分頁。重新整理會清空紀錄，保留設定。",
                "Test records stay in this tab and reset on refresh. Settings are retained."
              )}
            </p>
            {ready && <TestRollCall config={config} minutes={minutes} onLock={setLocked} />}
          </>
        )}
      </div>
      <Dialog
        title={t("點名設定", "Roll call settings")}
        open={dialog === "settings" && editable}
        onClose={() => setDialog(null)}
      >
        <RollCallSettings
          config={config}
          endTime={course?.endTime}
          canEdit={!course || canEdit}
          busy={busy}
          save={(next) => {
            if (
              course &&
              canEdit &&
              (next.startTime !== course.startTime ||
                next.lateThresholdMinutes !== course.lateThresholdMinutes)
            )
              submit("save", { settings: next })
            else apply(next)
          }}
        />
      </Dialog>
      {course && isAdmin && (
        <Dialog
          title={t("請人代開", "Delegate roll call")}
          open={dialog === "grant" && editable}
          onClose={() => setDialog(null)}
        >
          <form
            className="roll-form"
            onSubmit={(e) => {
              e.preventDefault()
              submit("grant", { email: String(new FormData(e.currentTarget).get("email")) })
            }}
          >
            <p>
              {course.name} · {config.startTime} · {minutes} {t("分鐘", "min")}
            </p>
            <p>
              {t(
                "僅限今天開場一次，代開者可投影 QR Code 和查看實到人數。請對方登入後到首頁查看。",
                "One start today, with a projected QR code and a present count. Ask the delegate to sign in."
              )}
            </p>
            <label>
              {t("對方登入過本站的 Google 信箱", "Their registered Google email")}
              <input type="email" name="email" required maxLength={254} />
            </label>
            <button className="btn" type="submit" disabled={busy}>
              {t("委託本堂課", "Assign this roll call")}
            </button>
          </form>
        </Dialog>
      )}
    </article>
  )
}
