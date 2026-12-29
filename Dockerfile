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
# SQLite は永続ボリューム /data に置く
ENV DATABASE_PATH=/data/todo.db
# 大きい写真やファイルを続けて扱うと、使い終わったメモリが OS に戻らず、メモリ512MB の機械では落ちる事がある。
# メモリを分けて持つ数を2つまでにして、膨らみを抑える(#1818)
ENV MALLOC_ARENA_MAX=2

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
# PWA用の静的ファイル(manifest / Service Worker / アイコン)
COPY --from=builder /app/public ./public
# 長くいた所の種類を当てる地図(#822。OpenStreetMap から抜き出した、駅・店などの位置だけ)
COPY --from=builder /app/places ./places

RUN mkdir -p /data
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
