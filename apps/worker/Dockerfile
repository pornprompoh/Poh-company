# =============================================================================
# Poh-company Headless Worker — Multi-Stage Production Dockerfile
# Build from monorepo root:
#   docker build -f apps/worker/Dockerfile -t poh-company-worker .
# =============================================================================

FROM node:22-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

WORKDIR /app

# -----------------------------------------------------------------------------
# Stage 1: Install all workspace deps & compile @poh-company/shared + worker
# -----------------------------------------------------------------------------
FROM base AS builder

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/worker/package.json ./apps/worker/package.json

RUN pnpm install --frozen-lockfile

COPY packages/shared ./packages/shared
COPY apps/worker ./apps/worker

RUN pnpm --filter @poh-company/shared build \
  && pnpm --filter @poh-company/worker build

# -----------------------------------------------------------------------------
# Stage 2: Minimal production runtime image
# -----------------------------------------------------------------------------
FROM base AS runner

ENV NODE_ENV=production
ENV WORKSPACE_ROOT=/data/workspaces

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/worker/package.json ./apps/worker/package.json

RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/worker/dist ./apps/worker/dist

RUN mkdir -p /data/workspaces

VOLUME ["/data/workspaces"]

CMD ["node", "apps/worker/dist/index.js"]
