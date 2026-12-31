"use client"
import Image from "next/image"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { useToast } from "@/components/shared/ToastProvider"

interface Task {
  id: string
  name: string
  minutes: number
  startTime: string
  live: { qr: string; present: number; validUntil: number } | null
}
const endpoint = "/api/rollcall-handoffs"

export function HandoffInbox() {
  const { t, apiErrorMessage } = usePreferences()
  const { showToast } = useToast()
  const router = useRouter()
  const [tasks, setTasks] = useState<Task[]>([])
  const [busy, setBusy] = useState(false)
  const [projected, setProjected] = useState<string | null>(null)
  useEffect(() => {
    if (busy) return
    let source: EventSource | undefined
    let clearQr: number | undefined
    function connect() {
      if (source && source.readyState !== EventSource.CLOSED) return
      const channel = new EventSource(`${endpoint}?stream=1`)
      source = channel
      channel.addEventListener("handoffs", (event) => {
        const { tasks: fresh, now }: { tasks: Task[]; now: number } = JSON.parse(
          (event as MessageEvent).data
        )
        window.clearTimeout(clearQr)
        setTasks(fresh)
        if (!fresh.length) channel.close()
        const live = fresh.flatMap((task) => (task.live ? [task.live.validUntil] : []))
        if (live.length)
          clearQr = window.setTimeout(
            () => setTasks([]),
            Math.max(0, Math.min(...live) - now + 500)
          )
      })
      channel.onerror = () => setTasks([])
    }
    connect()
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setProjected(null)
    }
    window.addEventListener("focus", connect)
    window.addEventListener("keydown", handleEscape)
    return () => {
      source?.close()
      window.clearTimeout(clearQr)
      window.removeEventListener("focus", connect)
      window.removeEventListener("keydown", handleEscape)
    }
  }, [busy])
  async function start(id: string) {
    setBusy(true)
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", id })
      })
      if (!response.ok)
        showToast(
          apiErrorMessage(
            await response.json(),
            "代開失敗，請確認委託。",
            "Unable to start roll call. Check your assignment."
          ),
          "error"
        )
      else router.refresh()
    } catch {
      showToast(
        t("連線中斷，請確認點名狀態。", "Connection interrupted. Check the roll call."),
        "error"
      )
    } finally {
      setBusy(false)
    }
  }
  if (projected && !tasks.some((task) => task.id === projected && task.live))
    return (
      <div className="panel roll-inbox roll-project">
        <h2>{t("投影已暫停", "Projection paused")}</h2>
        <p>{t("連線中斷或本堂代開已結束。", "Connection interrupted or assignment ended.")}</p>
        <button className="btn" type="button" onClick={() => setProjected(null)}>
          {t("離開投影", "Exit projection")}
        </button>
      </div>
    )
  if (!tasks.length) return null
  return (
    <section aria-label={t("代開任務", "Delegated roll calls")}>
      {tasks.map((task) => (
        <article
          key={task.id}
          className={`panel roll-inbox ${projected === task.id ? "roll-project" : ""}`}
        >
          <small>
            {t("代開任務", "Delegated roll call")} · {task.startTime} · {task.minutes}{" "}
            {t("分鐘", "min")}
          </small>
          <h2>{task.name}</h2>
          {task.live ? (
            <>
              <Image
                unoptimized
                width={320}
                height={320}
                src={task.live.qr}
                alt={t("簽到 QR Code", "Check-in QR code")}
              />
              <strong>
                {t("實到", "Present")} {task.live.present}
              </strong>
              <button
                type="button"
                className="btn secondary"
                onClick={() => setProjected((current) => (current === task.id ? null : task.id))}
              >
                {projected === task.id
                  ? t("離開投影", "Exit projection")
                  : t("投影 QR Code", "Project QR code")}
              </button>
            </>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={() => start(task.id)}>
              {t("代開本堂點名", "Start this roll call")}
            </button>
          )}
        </article>
      ))}
    </section>
  )
}
