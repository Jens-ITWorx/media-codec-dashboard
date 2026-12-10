ARG NODE_IMAGE=node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5
FROM ${NODE_IMAGE} AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json

RUN npm ci --include=optional
# Linux native bindings are declared as root optional dependencies so npm can
# select them from the cross-platform lockfile without a second tree mutation.
RUN npm rebuild better-sqlite3 esbuild

COPY backend ./backend
COPY frontend ./frontend

RUN npm run build
RUN npm prune --omit=dev && mkdir -p backend/node_modules

FROM ${NODE_IMAGE} AS runtime

ARG APP_REVISION=unknown

WORKDIR /app
ENV NODE_ENV=production
ENV APP_REVISION=${APP_REVISION}

LABEL org.opencontainers.image.revision="${APP_REVISION}"
LABEL org.opencontainers.image.licenses="AGPL-3.0-or-later"

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/node_modules ./backend/node_modules
COPY --from=build --chown=node:node /app/backend/package.json ./backend/package.json
COPY --from=build --chown=node:node /app/backend/dist ./backend/dist
COPY --from=build /app/frontend/dist ./frontend/dist
COPY docs/schemas/codec-lab-experiment.schema.json ./docs/schemas/

EXPOSE 1211

USER node

# The server listens before its asynchronous import and connector warm-up. A
# readiness probe therefore catches a failed startup without hiding it behind a
# ten-minute grace period, while still allowing a bounded warm-up window.
HEALTHCHECK --interval=15s --timeout=6s --start-period=120s --retries=12 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||1211)+'/api/health/ready',{signal:AbortSignal.timeout(5000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "backend/dist/server.js"]
