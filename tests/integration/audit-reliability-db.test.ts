import { randomUUID } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@prisma/client"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ client: null as unknown as PrismaClient }))
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: (_target, key) => Reflect.get(state.client, key) })
}))
vi.mock("@/lib/logger", () => ({ auditLogger: { info: vi.fn(), error: vi.fn() } }))

import { AuditWriteError, withAuditTransaction, writeAuditLog } from "@/lib/audit"

const databaseUrl = process.env.RETENTION_TEST_DATABASE_URL
const schema = `audit_reliability_${randomUUID().replaceAll("-", "")}`
const role = `${schema}_app`
// 套用至目前最新 migration：後續 migration 僅新增 enum 值與可空欄位，不影響本檔驗證的保留保護行為。
const migration = "20261202001000_add_audit_log_request_metadata"
let owner: Client
let runtime: Client

// 僅接受明確指定的測試資料庫；所有表都建立在獨立 schema，結束後移除。
describe.skipIf(!databaseUrl)("PostgreSQL audit reliability", () => {
  beforeAll(async () => {
    owner = new Client({ connectionString: databaseUrl })
    await owner.connect()
    await owner.query(`CREATE SCHEMA "${schema}"`)
    await owner.query(`SET search_path TO "${schema}"`)
    const root = new URL("../../prisma/migrations/", import.meta.url)
    for (const directory of readdirSync(root)
      .filter((name) => /^\d/.test(name))
      .sort()) {
      if (directory > migration) continue
      await owner.query(readFileSync(new URL(`${directory}/migration.sql`, root), "utf8"))
    }
    await owner.query(`
      INSERT INTO students (id, "studentCode", name, "updatedAt") VALUES
        ('student-1', 'A001', '王小明', now()),
        ('student-2', 'A002', '陳小華', now());
    `)
    await owner.query(`CREATE ROLE "${role}" NOLOGIN`)
    await owner.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`)
    await owner.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${schema}" TO "${role}"`
    )
    runtime = new Client({ connectionString: databaseUrl })
    await runtime.connect()
    await runtime.query(`SET ROLE "${role}"`)
    await runtime.query(`SET search_path TO "${schema}"`)
    state.client = new PrismaClient({
      adapter: new PrismaPg(
        { connectionString: databaseUrl, options: `-c search_path=${schema} -c role=${role}` },
        { schema }
      )
    })
  }, 30000)

  afterAll(async () => {
    await state.client?.$disconnect()
    await runtime?.end()
    if (owner) {
      await owner.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await owner.query(`DROP ROLE IF EXISTS "${role}"`)
      await owner.end()
    }
  })

  async function studentName(id: string) {
    const result = await owner.query<{ name: string }>(
      `SELECT name FROM "${schema}".students WHERE id = $1`,
      [id]
    )
    return result.rows[0]?.name ?? null
  }

  it("commits the change and its audit record together", async () => {
    await withAuditTransaction(async (tx, audit) => {
      await tx.student.update({
        where: { id: "student-1" },
        data: { name: "王小明（已更正）" }
      })
      await audit({
        eventType: "student_email_unbind",
        actorEmail: "admin@example.test",
        target: { studentId: "student-1" }
      })
    })

    expect(await studentName("student-1")).toBe("王小明（已更正）")
    const rows = await owner.query(`SELECT "eventType", "actorEmail" FROM "${schema}".audit_logs`)
    expect(rows.rows).toEqual([
      { eventType: "student_email_unbind", actorEmail: "admin@example.test" }
    ])
  })

  it("rolls the whole change back when the audit record cannot be written", async () => {
    await owner.query(`REVOKE INSERT ON "${schema}".audit_logs FROM "${role}"`)
    try {
      await expect(
        withAuditTransaction(async (tx, audit) => {
          await tx.student.update({
            where: { id: "student-2" },
            data: { name: "陳小華（已更正）" }
          })
          await audit({
            eventType: "student_email_unbind",
            actorEmail: "admin@example.test",
            target: { studentId: "student-2" }
          })
        })
      ).rejects.toBeInstanceOf(Error)

      // 稽核寫不進去時，學生姓名必須保持原樣，不能留下沒有紀錄的異動。
      expect(await studentName("student-2")).toBe("陳小華")
      await expect(
        writeAuditLog({
          eventType: "student_email_unbind",
          actorEmail: "admin@example.test",
          target: { studentId: "student-2" }
        })
      ).rejects.toBeInstanceOf(AuditWriteError)
    } finally {
      await owner.query(`GRANT INSERT ON "${schema}".audit_logs TO "${role}"`)
    }
  })

  it("keeps the audit file copy consistent with the committed records", async () => {
    const { auditLogger } = await import("@/lib/logger")
    const info = vi.mocked(auditLogger.info)
    info.mockClear()

    await withAuditTransaction(async (tx, audit) => {
      await tx.student.update({ where: { id: "student-2" }, data: { name: "陳小華" } })
      await audit({
        eventType: "student_email_unbind",
        actorEmail: "admin@example.test",
        target: { studentId: "student-2" }
      })
    })

    expect(info).toHaveBeenCalledTimes(1)
    // 稽核檔案只有在交易提交後才會拿到已保存的紀錄。
    const calls = info.mock.calls as unknown as Array<[string, Record<string, unknown>]>
    expect(calls[0][0]).toBe("audit")
    expect(calls[0][1]).toMatchObject({
      eventType: "student_email_unbind",
      actorEmail: "admin@example.test"
    })
  })
})
