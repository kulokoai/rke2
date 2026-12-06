# ── Stage 1: install dependencies ──────────────────────────────────────────
# bookworm (glibc), not alpine (musl): on cxorkes, host curl fetches npm
# tarballs fine but alpine+pnpm ETIMEDOUT on the same URLs (observed).
FROM node:22-bookworm-slim AS deps
WORKDIR /app
# Pin pnpm: 10.x line keeps lockfile v9 + legacy settings compatibility.
# pnpm 11 moves settings to pnpm-workspace.yaml/config.yaml (breaking).
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts=false

# ── Stage 2: build ──────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS builder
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
FROM node:22-bookworm-slim AS runner
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
ARG RAG_UI_BUILD_ID=unknown
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV RAG_UI_BUILD_ID=${RAG_UI_BUILD_ID}
ENV NEXT_TELEMETRY_DISABLED=1

RUN groupadd --system nodejs && useradd --system --gid nodejs --create-home nextjs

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
