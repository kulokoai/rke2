# ── Stage 1: install dependencies ──────────────────────────────────────────
FROM node:22-alpine AS deps
WORKDIR /app
# Pin pnpm: 10.x line keeps lockfile v9 + legacy settings compatibility.
# pnpm 11 moves settings to pnpm-workspace.yaml/config.yaml (breaking).
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
COPY package.json pnpm-lock.yaml ./
# Optional store prefetched by deploy.sh (pnpm fetch on --network=host).
# Empty dir is fine when absent from context.
COPY .pnpm-fetch-store/ /pnpm/store/
# Lab uplinks to registry.npmjs.org often ETIMEDOUT (vscode-artifacts.sh).
# Prefer IPv4 — IPv6 AAAA timeouts are a common cause of mass ETIMEDOUT here.
# Serialize fetches; prefer the prefetched store (--offline) when populated.
ENV NODE_OPTIONS=--dns-result-order=ipv4first \
    npm_config_fetch_retries=10 \
    npm_config_fetch_retry_mintimeout=20000 \
    npm_config_fetch_retry_maxtimeout=180000 \
    npm_config_fetch_timeout=600000 \
    npm_config_maxsockets=1
RUN set -eu; \
    pnpm config set store-dir /pnpm/store; \
    ok=0; \
    if [ "$(find /pnpm/store -type f 2>/dev/null | head -1 | wc -l)" -gt 0 ]; then \
      echo "Using prefetched pnpm store (offline install)..."; \
      if pnpm install --frozen-lockfile --offline --ignore-scripts=false; then \
        ok=1; \
      else \
        echo "Offline install incomplete — falling back to online install..."; \
      fi; \
    fi; \
    if [ "$ok" != 1 ]; then \
      for attempt in 1 2 3 4 5 6 7 8; do \
        if pnpm install --frozen-lockfile --ignore-scripts=false; then \
          ok=1; \
          break; \
        fi; \
        echo "pnpm install failed (attempt ${attempt}/8) — registry.npmjs.org ETIMEDOUT; retrying..."; \
        sleep $((attempt * 25)); \
      done; \
    fi; \
    [ "$ok" = 1 ]


# ── Stage 2: build ──────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app
ARG RAG_UI_BUILD_ID=unknown
ARG NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES=6
ARG NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS=500
ARG NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS=700
ARG NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS=2400
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# NEXT_PUBLIC_API_BASE_URL is used server-side only (BFF API routes).
# Baked at build time so the value is available in Route Handlers.
ENV NEXT_PUBLIC_API_BASE_URL=http://node-red:1880
ENV NEXT_PUBLIC_UPLOAD_CONCURRENCY=4
ENV NEXT_PUBLIC_UPLOAD_MAX_RETRIES=10
ENV NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES=${NEXT_PUBLIC_CHAT_HISTORY_MAX_MESSAGES}
ENV NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_USER_CHARS}
ENV NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_ASSISTANT_CHARS}
ENV NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS=${NEXT_PUBLIC_CHAT_HISTORY_TOTAL_CHARS}
ENV RAG_UI_BUILD_ID=${RAG_UI_BUILD_ID}
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

# ── Stage 3: production runner ──────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
ARG RAG_UI_BUILD_ID=unknown
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV RAG_UI_BUILD_ID=${RAG_UI_BUILD_ID}
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup -S nodejs && adduser -S nextjs -G nodejs

# Built app + full node_modules
COPY --from=builder --chown=nextjs:nodejs /app/.next ./.next
COPY --from=builder --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/package.json /app/pnpm-lock.yaml ./
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

# Persistent data directory
RUN mkdir -p /data && chown nextjs:nodejs /data

USER nextjs
EXPOSE 3000

# WP6 (SQLite retirement) / B4 (ORM removed): no migrate, no seed — auth and persistence
# live in the kuloko-api control plane (Postgres). The container creates and
# uses NO local database file.
# Start Next directly: `pnpm start` made Corepack download pnpm at every pod start (the pnpm
# cache is root's; this runs as `nextjs`), which fails on an offline/air-gapped appliance.
CMD ["node_modules/.bin/next", "start"]
