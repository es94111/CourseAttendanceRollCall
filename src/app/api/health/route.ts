import { json } from "@/lib/api"
import { prisma } from "@/lib/prisma"

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`
    return json({ status: "ok", db: "connected" })
  } catch {
    return json({ status: "error", db: "disconnected" }, { status: 503 })
  }
}
