import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient, type User } from "@prisma/client"
import { Client } from "pg"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { POST as open } from "@/app/api/courses/[id]/sessions/route"
import { GET, POST } from "@/app/api/rollcall-handoffs/route"
import { POST as reopen } from "@/app/api/sessions/[id]/reopen/route"
import { hashSessionToken, SESSION_TOKEN_COOKIE_NAME } from "@/lib/auth-session"
import { todayCourseStart } from "@/lib/time"

const state = vi.hoisted(() => ({ db: null as unknown as PrismaClient, user: null as User | null }))
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: (_t, k) => Reflect.get(state.db, k) })
}))
vi.mock("@/lib/logger", () => ({
  auditLogger: { info: vi.fn(), error: vi.fn() },
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }
}))
const requestUser = new AsyncLocalStorage<User>()
vi.mock("@/lib/auth", () => ({
  auth: async () => {
    const user = requestUser.getStore() ?? state.user
    return user ? { user } : null
  }
}))
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ origin: process.env.NEXTAUTH_URL ?? "http://localhost:3000" })
}))
vi.mock("@/lib/connection-access", () => ({
  checkConnectionAccess: async () => ({ allowed: true })
}))
vi.mock("@/lib/error-events", () => ({ recordErrorEvent: vi.fn(async () => undefined) }))
vi.mock("@/lib/ragic-sync", () => ({
  safelyFinalizeSessionRagicSync: vi.fn(),
  safelyEnqueueExistingSessionRagicSync: vi.fn()
}))

const url = process.env.RETENTION_TEST_DATABASE_URL
const schema = `handoff_${randomUUID().replaceAll("-", "")}`
const endpoint = "http://localhost:3000/api/rollcall-handoffs"
const request = (body: unknown) =>
  new Request(endpoint, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" }
  })
async function settled(result: Promise<Response | undefined>) {
  const response = await result
  if (!response) throw new Error("No response from route handler")
  return response
}
const action = (body: unknown) => settled(POST(request(body)))
const inbox = async () => {
  const res = await GET(new Request(endpoint))
  expect(res.status).toBe(200)
  expect(res.headers.get("cache-control")).toBe("no-store")
  return res.json()
}
let owner: Client
let admin: User
let helper: User
let other: User
let courseId: string
function grantBody() {
  return { action: "grant", courseId, email: helper.email, autoExpireMinutes: 12 }
}
async function delegate() {
  state.user = admin
  expect((await action(grantBody())).status).toBe(200)
  state.user = helper
  const list = await inbox()
  const assigned = list.find((task: { name: string }) => task.name === courseId)
  expect(assigned.live).toBe(null)
  return assigned.id as string
}
describe.skipIf(!url)("single use roll call with PostgreSQL", () => {
  beforeAll(async () => {
    owner = new Client({ connectionString: url })
    await owner.connect()
    await owner.query(`CREATE SCHEMA "${schema}"`)
    await owner.query(`SET search_path TO "${schema}"`)
    const root = new URL("../../prisma/migrations/", import.meta.url)
    for (const dir of readdirSync(root)
      .filter((d) => /^\d/.test(d))
      .sort())
      await owner.query(readFileSync(new URL(`${dir}/migration.sql`, root), "utf8"))
    state.db = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString: url, options: `-c search_path=${schema}` },
        { schema }
      )
    })
  }, 60000)
  afterAll(async () => {
    await state.db?.$disconnect()
    if (owner) {
      await owner.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await owner.end()
    }
  })
  beforeEach(async () => {
    const account = (role: "admin" | "student") =>
      state.db.user.create({ data: { email: `${randomUUID()}@example.test`, role } })
    admin = await account("admin")
    helper = await account("student")
    other = await account("student")
    courseId = randomUUID()
    await state.db.course.create({
      data: {
        id: courseId,
        name: courseId,
        startTime: "09:00",
        endTime: "12:00",
        lateThresholdMinutes: 10,
        dayOfWeek: 1
      }
    })
    state.user = null
  })
  it("excludes unrelated accounts and prevents a second open, even concurrently", async () => {
    expect((await action(grantBody())).status).toBe(401)
    state.user = other
    expect((await action(grantBody())).status).toBe(403)
    const id = await delegate()
    state.user = other
    expect(await inbox()).toEqual([])
    expect((await action({ action: "start", id })).status).toBe(404)
    state.user = helper
    const results = await Promise.all([
      action({ action: "start", id }),
      action({ action: "start", id })
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 404])
    const sessions = await state.db.attendanceSession.findMany({ where: { courseId } })
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({
      createdBy: helper.id,
      officialStartTime: todayCourseStart("09:00"),
      autoExpireMinutes: 12
    })
    const [task] = await inbox()
    expect(Object.keys(task).sort()).toEqual(["id", "live", "minutes", "name", "startTime"])
    expect(task.live.qr).toMatch(/^data:image\/png/)
    expect(task.live.present).toBe(0)
    expect((await action({ action: "revoke", id })).status).toBe(403)
    state.user = admin
    expect((await action({ action: "revoke", id })).status).toBe(200)
    state.user = helper
    expect(await inbox()).toEqual([])
    expect((await action({ action: "start", id })).status).toBe(404)
    expect(await state.db.attendanceSession.count({ where: { courseId, status: "active" } })).toBe(
      1
    )
    expect(
      await state.db.auditLog.count({ where: { actorId: helper.id, eventType: "session_opened" } })
    ).toBe(1)
    expect((await state.db.user.findUniqueOrThrow({ where: { id: helper.id } })).role).toBe(
      "student"
    )
  })
  it("prevents replay if the owner started the class or reopened the same session", async () => {
    const id = await delegate()
    state.user = admin
    const response = await settled(
      open(request({ today: true, autoExpireMinutes: 15 }), {
        params: { id: courseId }
      })
    )
    expect(response.status).toBe(201)
    const session = await response.json()
    expect(new Date(session.officialStartTime)).toEqual(todayCourseStart("09:00"))
    await state.db.attendanceSession.update({
      where: { id: session.id },
      data: { status: "closed" }
    })
    state.user = helper
    expect((await action({ action: "start", id })).status).toBe(404)
    const granted = await delegate()
    expect((await action({ action: "start", id: granted })).status).toBe(200)
    const live = await state.db.attendanceSession.findFirstOrThrow({
      where: { courseId, status: "active" }
    })
    await state.db.attendanceSession.update({ where: { id: live.id }, data: { status: "closed" } })
    state.user = admin
    expect((await reopen(request({}), { params: { id: live.id } })).status).toBe(200)
    state.user = helper
    expect(await inbox()).toEqual([])
  })
  it("opens two distinct courses with reciprocal assignments concurrently", async () => {
    helper = await state.db.user.update({ where: { id: helper.id }, data: { role: "admin" } })
    const first = await delegate()
    const secondCourse = await state.db.course.create({
      data: { name: "第二堂", dayOfWeek: 2, startTime: "10:00", endTime: "11:00" }
    })
    expect(
      (await action({ ...grantBody(), email: admin.email, courseId: secondCourse.id })).status
    ).toBe(200)
    const second = await state.db.rollCallHandoff.findUniqueOrThrow({
      where: { courseId: secondCourse.id }
    })
    state.user = null
    const responses = await Promise.all([
      requestUser.run(helper, () => action({ action: "start", id: first })),
      requestUser.run(admin, () => action({ action: "start", id: second.id }))
    ])
    expect(responses.map((r) => r.status)).toEqual([200, 200])
    expect(
      await state.db.attendanceSession.count({
        where: { courseId: { in: [courseId, secondCourse.id] }, status: "active" }
      })
    ).toBe(2)
  })
  it("stops the projection stream on sign-out", async () => {
    const id = await delegate()
    expect((await action({ action: "start", id })).status).toBe(200)
    const token = randomUUID()
    const session = await state.db.session.create({
      data: {
        sessionToken: hashSessionToken(token),
        userId: helper.id,
        expires: new Date(Date.now() + 60000)
      }
    })
    const res = await GET(
      new Request(`${endpoint}?stream=1`, {
        headers: { cookie: `${SESSION_TOKEN_COOKIE_NAME}=${token}` }
      })
    )
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    const reader = res.body?.getReader()
    if (!reader) throw new Error("No stream")
    try {
      const decoder = new TextDecoder()
      expect(decoder.decode((await reader.read()).value)).toContain("data:image/png")
      await state.db.session.delete({ where: { id: session.id } })
      expect(decoder.decode((await reader.read()).value)).toContain('"tasks":[]')
      expect((await reader.read()).done).toBe(true)
    } finally {
      await reader.cancel()
    }
  }, 10000)
  it("expires overdue sessions before granting or starting from the dashboard", async () => {
    state.user = admin
    const stale = () =>
      state.db.attendanceSession.create({
        data: {
          courseId,
          createdBy: admin.id,
          officialStartTime: todayCourseStart("09:00"),
          createdAt: new Date(Date.now() - 600000),
          autoExpireMinutes: 1
        }
      })
    await stale()
    const id = await delegate()
    state.user = admin
    expect((await action({ action: "revoke", id })).status).toBe(200)
    await stale()
    const response = await settled(
      open(request({ today: true, autoExpireMinutes: 10 }), { params: { id: courseId } })
    )
    expect(response.status).toBe(201)
    expect(await state.db.attendanceSession.count({ where: { courseId, status: "expired" } })).toBe(
      2
    )
    expect(await state.db.attendanceSession.count({ where: { courseId, status: "active" } })).toBe(
      1
    )
  })
  it("expires an unused grant and rechecks issuer privileges", async () => {
    const id = await delegate()
    await state.db.user.update({ where: { id: admin.id }, data: { role: "student" } })
    expect((await action({ action: "start", id })).status).toBe(404)
    await state.db.user.update({ where: { id: admin.id }, data: { role: "admin" } })
    await state.db.rollCallHandoff.update({ where: { id }, data: { expiresAt: new Date(0) } })
    expect((await action({ action: "start", id })).status).toBe(404)
    expect(await inbox()).toEqual([])
    expect(await state.db.attendanceSession.count({ where: { courseId } })).toBe(0)
  })
})
