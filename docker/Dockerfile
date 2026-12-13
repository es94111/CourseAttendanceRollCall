# syntax=docker/dockerfile:1
FROM node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS build-base

FROM build-base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

FROM build-base AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV TZ=Asia/Taipei
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json next.config.ts next-env.d.ts \
     tsconfig.json postcss.config.mjs tailwind.config.ts prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
COPY public ./public
RUN ./node_modules/.bin/prisma generate && npm run build

FROM build-base AS prisma-cli
WORKDIR /prisma-cli
COPY docker/prisma-cli/package.json docker/prisma-cli/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-fund --no-audit
COPY prisma.config.ts ./
COPY prisma ./prisma
# prisma.config.ts import ./src/lib/db-url（TLS 強制）：prisma-cli 階段
# 也要帶上它，否則 migrator／runner 的 prisma migrate deploy 會在載入
# config 時 Cannot find module './src/lib/db-url' 而失敗（D-#1 回歸）。
COPY src/lib/db-url.ts ./src/lib/db-url.ts

FROM build-base AS runtime-files
# Install signed runtime libraries into a clean root. Keep the APK database for vulnerability scans.
# Preserve the existing application's numeric identity for mounted log directories.
RUN install -d /runtime/etc/apk /runtime/usr/local/bin \
    && cp -a /etc/apk/keys /etc/apk/repositories /runtime/etc/apk/ \
    && apk --root /runtime --initdb --no-cache --no-scripts add \
        alpine-release ca-certificates-bundle libstdc++ libatomic libssl3 libcrypto3 zlib tzdata \
    && cp /usr/local/bin/node /runtime/usr/local/bin/node \
    && install -d -m 1777 /runtime/tmp \
    && install -d -m 0750 -o 100 -g 101 /runtime/app/logs /runtime/app/.next/cache \
    && printf 'root:x:0:0:root:/root:/sbin/nologin\nnextjs:x:100:101:Next.js:/tmp:/sbin/nologin\n' > /runtime/etc/passwd \
    && printf 'root:x:0:\nnodejs:x:101:\n' > /runtime/etc/group

FROM scratch AS runtime
COPY --from=runtime-files /runtime/ /
WORKDIR /app
ENV PATH=/usr/local/bin
ENV HOME=/tmp
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV TZ=Asia/Taipei
USER 100:101

FROM runtime AS migrator
COPY --from=prisma-cli /prisma-cli/ ./
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

FROM runtime AS web
ENV HOSTNAME=0.0.0.0
ENV SKIP_STARTUP_MIGRATE=true
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY scripts/ragic-sync-cron.mjs scripts/log-retention-cron.mjs scripts/cron-config.mjs ./scripts/
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "server.js"]

FROM web AS runner
ENV SKIP_STARTUP_MIGRATE=false
COPY --from=prisma-cli /prisma-cli/ ./.prisma-cli/
