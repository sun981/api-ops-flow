# ---- Build Stage ----
FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json ./apps/frontend/

RUN npm ci

COPY packages/ ./packages/
COPY apps/ ./apps/

RUN npm run build

# ---- Production Runtime Stage ----
FROM node:24-slim AS runner
WORKDIR /app

# Install lightweight Python 3 runtime for Python Code Nodes
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data
ENV FRONTEND_DIST_DIR=/app/apps/frontend/dist

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json ./apps/frontend/

RUN npm ci --omit=dev

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/backend/dist ./apps/backend/dist
COPY --from=builder /app/apps/backend/handbook ./apps/backend/handbook
COPY --from=builder /app/apps/frontend/dist ./apps/frontend/dist

RUN mkdir -p /app/data

EXPOSE 4000

CMD ["node", "apps/backend/dist/server.js"]
