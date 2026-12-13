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
vi.mock("@/lib/logger", () => ({
  auditLogger: { info: vi.fn() },
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() }
}))

import { purgeExpiredLogs } from "@/lib/log-retention"

const databaseUrl = process.env.RETENTION_TEST_DATABASE_URL
const schema = `retention_${randomUUID().replaceAll("-", "")}`
const role = `${schema}_app`
const migration = "20261016000000_log_retention_protection"
let owner: Client
let runtime: Client

// 僅接受明確指定的測試資料庫；所有表都建立在獨立 schema，結束後移除。
describe.skipIf(!databaseUrl)("PostgreSQL log retention enforcement", () => {
  beforeAll(async () => {
    owner = new Client({ connectionString: databaseUrl })
    await owner.connect()
    await owner.query(`CREATE SCHEMA "${schema}"`)
    await owner.query(`SET search_path TO "${schema}"`)
    const root = new URL("../../prisma/migrations/", import.meta.url)
    for (const directory of readdirSync(root)
      .filter((name) => /^\d/.test(name))
      .sort()) {
      if (directory >= migration) break
      await owner.query(readFileSync(new URL(`${directory}/migration.sql`, root), "utf8"))
    }
    await owner.query(`
      INSERT INTO users (id, email, "updatedAt") VALUES ('actor', 'actor@example.test', now());
      INSERT INTO audit_logs (id, "eventType", "actorId", "actorEmail", target, "createdAt") VALUES
        ('fresh-audit', 'role_change', 'actor', 'actor@example.test', '{}', now()),
        ('expired-audit', 'role_change', null, 'system', '{}', now() - interval '3 years'),
        ('protected-audit', 'role_change', null, 'system', '{}', now() - interval '2 years' + interval '1 day');
      INSERT INTO audit_logs (id, "eventType", "actorEmail", target, "createdAt")
        SELECT 'bulk-audit-' || n, 'role_change', 'system', '{}', now() - interval '2 years' - interval '1 day'
        FROM generate_series(1, 1001) n;
      INSERT INTO error_events (id, code, "httpStatus", message, "createdAt") VALUES
        ('fresh-error', 'NOT_FOUND', 404, 'test', now()),
        ('expired-error', 'NOT_FOUND', 404, 'test', now() - interval '91 days'),
        ('protected-error', 'NOT_FOUND', 404, 'test', now() - interval '90 days' + interval '1 day');
      INSERT INTO error_events (id, code, "httpStatus", message, "createdAt")
        SELECT 'bulk-error-' || n, 'NOT_FOUND', 404, 'test', now() - interval '91 days'
        FROM generate_series(1, 1001) n;
    `)
    await owner.query(readFileSync(new URL(`${migration}/migration.sql`, root), "utf8"))
    // 後續 migration（新增 enum 值與可空欄位）一併套用，讓 schema 與目前 Prisma client 一致；
    // 它們不更動保留保護 trigger，本檔驗證的階段性行為不受影響。
    for (const directory of readdirSync(root)
      .filter((name) => /^\d/.test(name))
      .sort()) {
      if (directory <= migration) continue
      await owner.query(readFileSync(new URL(`${directory}/migration.sql`, root), "utf8"))
    }
    await owner.query(`CREATE ROLE "${role}" NOLOGIN`)
    await owner.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`)
    await owner.query(
      `GRANT SELECT, INSERT, DELETE ON ALL TABLES IN SCHEMA "${schema}" TO "${role}"`
    )
    await owner.query(`GRANT UPDATE (id) ON audit_logs, error_events TO "${role}"`)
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

  it.each(["audit_logs", "error_events"])(
    "rejects updates and early deletes on %s",
    async (table) => {
      await expect(runtime.query(`UPDATE "${table}" SET id = id`)).rejects.toMatchObject({
        code: "23514"
      })
      await expect(
        owner.query(`UPDATE "${table}" SET "createdAt" = now() - interval '10 years'`)
      ).rejects.toMatchObject({ code: "23514" })
      await expect(
        runtime.query(`DELETE FROM "${table}" WHERE id LIKE 'fresh-%' OR id LIKE 'protected-%'`)
      ).rejects.toMatchObject({ code: "23514" })
      await expect(runtime.query(`TRUNCATE "${table}"`)).rejects.toMatchObject({ code: "42501" })
      await expect(owner.query(`TRUNCATE "${table}"`)).rejects.toMatchObject({ code: "23514" })
      await expect(
        runtime.query(`ALTER TABLE "${table}" DISABLE TRIGGER ALL`)
      ).rejects.toMatchObject({ code: "42501" })
    }
  )

  it("rejects content updates even when records have already expired", async () => {
    await expect(
      owner.query(`UPDATE audit_logs SET target = '{"changed":true}' WHERE id = 'expired-audit'`)
    ).rejects.toMatchObject({ code: "23514" })
    await expect(
      owner.query(`UPDATE error_events SET message = 'changed' WHERE id = 'expired-error'`)
    ).rejects.toMatchObject({ code: "23514" })
  })

  it("overrides backdated insertion timestamps using the database clock", async () => {
    const audit = await runtime.query(`
      INSERT INTO audit_logs (id, "eventType", "actorEmail", target, "createdAt")
      VALUES ('backdated-audit', 'role_change', 'system', '{}', '2000-01-01')
      RETURNING "createdAt" > (now() AT TIME ZONE 'UTC') - interval '1 minute' AS recent
    `)
    const error = await runtime.query(`
      INSERT INTO error_events (id, code, "httpStatus", message, "createdAt")
      VALUES ('backdated-error', 'NOT_FOUND', 404, 'test', '2000-01-01')
      RETURNING "createdAt" > (now() AT TIME ZONE 'UTC') - interval '1 minute' AS recent
    `)
    expect(audit.rows[0].recent).toBe(true)
    expect(error.rows[0].recent).toBe(true)
  })

  it("permits only expired deletion and keeps actor snapshots after user deletion", async () => {
    expect(
      (await runtime.query("DELETE FROM audit_logs WHERE id = 'expired-audit'")).rowCount
    ).toBe(1)
    expect(
      (await runtime.query("DELETE FROM error_events WHERE id = 'expired-error'")).rowCount
    ).toBe(1)
    await runtime.query("DELETE FROM users WHERE id = 'actor'")
    const { rows } = await runtime.query(
      `SELECT "actorId", "actorEmail" FROM audit_logs WHERE id = 'fresh-audit'`
    )
    expect(rows[0]).toEqual({ actorId: "actor", actorEmail: "actor@example.test" })
  })

  it("skips a competing cleanup while its transaction advisory lock is held", async () => {
    await owner.query("BEGIN; SELECT pg_advisory_xact_lock(71348921)")
    try {
      expect(await purgeExpiredLogs()).toMatchObject({
        skipped: true,
        auditDeleted: 0,
        errorDeleted: 0
      })
    } finally {
      await owner.query("ROLLBACK")
    }
  })

  it("rolls back deletions when their audit summary cannot be persisted", async () => {
    await owner.query(
      `ALTER TABLE audit_logs ADD CONSTRAINT test_reject_cleanup CHECK ("eventType" <> 'log_retention_cleanup') NOT VALID`
    )
    try {
      await expect(purgeExpiredLogs()).rejects.toThrow()
      expect(
        (
          await owner.query(
            "SELECT count(*)::int AS total FROM audit_logs WHERE id LIKE 'bulk-audit-%'"
          )
        ).rows[0].total
      ).toBe(1001)
      expect(
        (
          await owner.query(
            "SELECT count(*)::int AS total FROM error_events WHERE id LIKE 'bulk-error-%'"
          )
        ).rows[0].total
      ).toBe(1001)
    } finally {
      await owner.query("ALTER TABLE audit_logs DROP CONSTRAINT test_reject_cleanup")
    }
  })

  it("clears two bounded batches, retains unexpired data and records the deleted counts", async () => {
    expect(await purgeExpiredLogs()).toMatchObject({
      skipped: false,
      auditDeleted: 1000,
      errorDeleted: 1000
    })
    expect(await purgeExpiredLogs()).toMatchObject({
      skipped: false,
      auditDeleted: 1,
      errorDeleted: 1
    })
    expect(await purgeExpiredLogs()).toMatchObject({
      skipped: false,
      auditDeleted: 0,
      errorDeleted: 0
    })
    const { rows } = await owner.query(
      `SELECT target FROM audit_logs WHERE "eventType" = 'log_retention_cleanup' ORDER BY "createdAt"`
    )
    expect(rows).toHaveLength(2)
    expect(rows.map(({ target }) => [target.auditDeleted, target.errorDeleted])).toEqual([
      [1000, 1000],
      [1, 1]
    ])
    expect(
      (await owner.query("SELECT id FROM audit_logs WHERE id = 'protected-audit'")).rowCount
    ).toBe(1)
    expect(
      (await owner.query("SELECT id FROM error_events WHERE id = 'protected-error'")).rowCount
    ).toBe(1)
  })
})
