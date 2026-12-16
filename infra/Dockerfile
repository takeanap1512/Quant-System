# One Dockerfile, three images:  docker build -f infra/Dockerfile --target api|worker|web .
# Build context is the repository root.

FROM node:24-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
WORKDIR /repo

# ---- dependencies and builds -------------------------------------------------

FROM base AS workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/

FROM workspace AS backend-build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @qts/api... --filter @qts/worker...
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
# prisma generate only reads the schema; it does not connect to this URL.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm --filter @qts/shared --filter @qts/db build \
 && pnpm --filter @qts/api --filter @qts/worker build

FROM workspace AS web-build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @qts/web...
COPY apps/web apps/web
ENV NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @qts/web build

# ---- runtime images ----------------------------------------------------------

# The backend images keep the built workspace as-is (including the Prisma CLI, which the
# deploy step uses to run migrations). Simple and predictable; image size is not the
# constraint on a small VM, memory is.
FROM base AS api
ENV NODE_ENV=production
COPY --from=backend-build /repo /repo
WORKDIR /repo/apps/api
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

FROM base AS worker
ENV NODE_ENV=production
COPY --from=backend-build /repo /repo
WORKDIR /repo/apps/worker
USER node
CMD ["node", "dist/main.js"]

FROM node:24-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=web-build /repo/apps/web/.next/standalone ./
COPY --from=web-build /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
