#!/usr/bin/env bash
set -euo pipefail

runner_image=${1:?Pass the default runner image}
web_image=${2:?Pass the web image}
migrator_image=${3:?Pass the migrator image}
prefix="rollcall-smoke-$$"
network="$prefix"
database="$prefix-db"
runner="$prefix-runner"
web="$prefix-web"
probe="$prefix-probe"
password="$(openssl rand -hex 16)"
session_token="$(openssl rand -hex 32)"
db_owner="postgresql://postgres:$password@$database:5432"
migration_count="$(find prisma/migrations -name migration.sql | wc -l | tr -d ' ')"

cleanup() {
  local result=$?
  if (( result != 0 )); then
    docker logs --tail 35 "$runner" >&2 || true
    docker logs --tail 35 "$web" >&2 || true
    docker logs --tail 20 "$probe" >&2 || true
  fi
  docker container rm -f -v "$probe" "$web" "$runner" "$database" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT

psql() {
  docker exec -i "$database" psql -X -v ON_ERROR_STOP=1 -U postgres "$@"
}

start_app() {
  local name="$1" image="$2" database_url="$3"
  docker run -d --network "$network" --name "$name" \
    -e DATABASE_URL="$database_url" -e NEXTAUTH_URL="http://$name:3000" \
    -e NEXTAUTH_SECRET="$(openssl rand -hex 32)" -e QR_SECRET="$(openssl rand -hex 32)" \
    -e GOOGLE_CLIENT_ID=rollcall-smoke-fixture -e GOOGLE_CLIENT_SECRET=rollcall-smoke-fixture \
    "$image" >/dev/null

  for ((attempt = 0; attempt < 40; attempt++)); do
    if docker exec "$name" node -e 'fetch("http://127.0.0.1:3000/api/health", {
      signal: AbortSignal.timeout(2000)
    }).then(r => { if (!r.ok) process.exitCode = 1 }).catch(() => { process.exitCode = 1 })' >/dev/null 2>&1; then
      docker exec "$name" node -e '
        const assert = require("node:assert/strict")
        const fs = require("node:fs")
        assert.equal(process.getuid(), 100)
        assert.equal(process.getgid(), 101)
        for (const path of ["/bin/sh", "/sbin/apk", "/usr/local/bin/npm"]) {
          assert.ok(!fs.existsSync(path), path)
        }
        fs.accessSync("/app/logs", fs.constants.W_OK)
        fs.accessSync("/app/.next/cache", fs.constants.W_OK)
      '
      echo "$name health=200 uid=100 gid=101"
      return
    fi
    if [[ "$(docker inspect --format '{{.State.Running}}' "$name")" != true ]]; then
      return 1
    fi
    sleep 1
  done
  return 1
}

expect_migrations() {
  local count
  count="$(psql -d "$1" -Atc 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')"
  test "$count" = "$migration_count"
  echo "$1 migrations=$count"
}

stop_app() {
  docker stop --time 30 "$1" >/dev/null
  local exit_code
  exit_code="$(docker inspect --format '{{.State.ExitCode}}' "$1")"
  test "$exit_code" = 143
  echo "$1 SIGTERM exit=$exit_code"
}

docker network create --internal "$network" >/dev/null
# Postgres 映像釘 digest（與 docker-compose.yml 同一版本）：tag 可被重新指向，
# digest 才是不可變版本。更新版本時請同步更新 digest
#（docker buildx imagetools inspect postgres:18-alpine）。
docker run -d --name "$database" --network "$network" --tmpfs /var/lib/postgresql \
  -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=rollcall_runner postgres:18-alpine@sha256:160c9d77c84f677c94b26bd4756374f9e5a482a2d225b727776e4d8ad864bf58 >/dev/null
for ((attempt = 0; attempt < 30; attempt++)); do
  if docker exec "$database" pg_isready -h 127.0.0.1 -U postgres -d rollcall_runner >/dev/null; then
    break
  fi
  sleep 1
done
docker exec "$database" pg_isready -h 127.0.0.1 -U postgres -d rollcall_runner

start_app "$runner" "$runner_image" "$db_owner/rollcall_runner"
expect_migrations rollcall_runner
stop_app "$runner"

psql -d postgres -c 'CREATE DATABASE rollcall_web'
docker run --rm --network "$network" -e DATABASE_URL="$db_owner/rollcall_web" "$migrator_image"
expect_migrations rollcall_web

psql -d rollcall_web --set=app_password="$password" --set=session_token="$session_token" <<'SQL'
CREATE ROLE rollcall_app LOGIN PASSWORD :'app_password';
GRANT USAGE ON SCHEMA public TO rollcall_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rollcall_app;
INSERT INTO users (id, email, role, "updatedAt")
VALUES ('smoke-admin', 'admin@example.test', 'admin', now());
INSERT INTO sessions (id, "sessionToken", "userId", expires)
VALUES ('smoke-auth', encode(sha256(convert_to(:'session_token', 'UTF8')), 'hex'), 'smoke-admin', now() + interval '5 minutes');
INSERT INTO courses (id, name, "dayOfWeek", "startTime", "endTime", "updatedAt")
VALUES ('smoke-course', 'Smoke test course', 1, '08:00', '10:00', now());
INSERT INTO attendance_sessions (id, "courseId", "officialStartTime", "updatedAt")
VALUES ('smoke-session', 'smoke-course', now(), now());
SQL
start_app "$web" "$web_image" "postgresql://rollcall_app:$password@$database:5432/rollcall_web"

docker run -d --name "$probe" --network "$network" --entrypoint node \
  -e APP_HOST="$web" -e SMOKE_SESSION="$session_token" "$web_image" -e '
  const assert = require("node:assert/strict")
  async function readStream(path, event) {
    const response = await fetch(`http://${process.env.APP_HOST}:3000${path}`, {
      headers: { cookie: `__Secure-authjs.session-token=${process.env.SMOKE_SESSION}`, "sec-fetch-site": "same-origin" },
      signal: AbortSignal.timeout(45000)
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get("content-type"), /^text\/event-stream/)
    const decoder = new TextDecoder()
    let pending = ""
    let opened = false
    for await (const chunk of response.body) {
      if (opened) continue
      pending += decoder.decode(chunk, { stream: true })
      if (pending.includes(`event: ${event}\n`)) {
        opened = true
        console.log(`open ${event}`)
      }
    }
    assert.ok(opened, `Missing ${event}`)
    console.log(`closed ${event}`)
  }
  Promise.all([
    readStream("/api/courses/smoke-course/statistics/stream", "statistics_update"),
    readStream("/api/sessions/smoke-session/stream", "qrcode_update")
  ]).catch(error => { console.error(error); process.exitCode = 1 })' >/dev/null

for ((attempt = 0; attempt < 20; attempt++)); do
  opened="$(docker logs "$probe")"
  if [[ "$opened" == *'open statistics_update'* && "$opened" == *'open qrcode_update'* ]]; then
    break
  fi
  sleep 1
done
[[ "$opened" == *'open statistics_update'* && "$opened" == *'open qrcode_update'* ]]
test "$(docker inspect --format '{{.State.Running}}' "$probe")" = true
stop_app "$web"
test "$(docker wait "$probe")" = 0
docker logs "$probe"
