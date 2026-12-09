import "@testing-library/jest-dom/vitest"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.QR_SECRET ??= "test-secret-with-at-least-thirty-two-characters"
process.env.NEXTAUTH_SECRET ??= "test-nextauth-secret-with-thirty-two-characters"
process.env.NEXTAUTH_URL ??= "http://localhost:3000"
process.env.ADMIN_EMAILS ??= "admin@example.edu"
process.env.RAGIC_ENABLED = "false"
// 事件暫存檔寫到系統暫存目錄，不寫進專案的 logs/。
process.env.EVENT_SPOOL_DIR ??= join(tmpdir(), `rollcall-spool-test-${process.pid}`)
