import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@prisma/client"
import { enforceDatabaseTls } from "@/lib/db-url"

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

function createPrismaClient() {
  // 遠端資料庫強制 sslmode=require（本機回環例外），見 src/lib/db-url.ts。
  const connectionString = enforceDatabaseTls(process.env.DATABASE_URL ?? "")
  const adapter = new PrismaPg({
    connectionString,
    max: 5,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 5_000,
    keepAlive: false,
    allowExitOnIdle: true
  })
  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"]
  })
}

let lazyClient: PrismaClient | undefined

function getClient(): PrismaClient {
  if (globalForPrisma.prisma) return globalForPrisma.prisma
  if (lazyClient) return lazyClient
  lazyClient = createPrismaClient()
  if (process.env.NODE_ENV !== "production") {
    globalForPrisma.prisma = lazyClient
  }
  return lazyClient
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop, receiver) {
    return Reflect.get(getClient(), prop, receiver)
  }
})
