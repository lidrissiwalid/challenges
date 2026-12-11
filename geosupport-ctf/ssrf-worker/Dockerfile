FROM node:22-alpine AS builder

WORKDIR /build

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json worker.ts ./
RUN npm run build

# ── Runtime image ─────────────────────────────────────────────────────────────
FROM node:22-alpine AS runtime

RUN addgroup -S worker && adduser -S worker -G worker

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=builder /build/dist ./dist

RUN chown -R worker:worker /app

USER worker

# Job server port (default 4000)
EXPOSE 4000

CMD ["node", "dist/worker.js"]
