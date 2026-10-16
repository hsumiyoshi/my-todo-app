# ---- build ----
FROM node:22-slim AS builder
# better-sqlite3 のプリビルドが取れない環境向けにソースビルドの道具を入れておく
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- run ----
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV DATABASE_PATH=/data/renshu.db
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
RUN mkdir -p /data
VOLUME /data
EXPOSE 3000
# 前の版が書いた画面の控え(route-cache)が残ると、無くなったJSを読みに行き、画面が「Application error」で止まる。
# 起動のたびに消してから立ち上げる
CMD ["sh", "-c", "rm -rf .next/server/route-cache && exec node server.js"]
