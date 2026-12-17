# 川嶋メソッド SIM発信エンジン（Railway は、このファイルを見つけて自動で使う。Root Directory を /engine にする）
FROM node:22-slim

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data

WORKDIR /app

# 部品（package-lock.json のとおりに入れる）
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# 本体
COPY server.js ./
COPY src ./src
COPY public ./public

# データの置き場（Postgres が無いときの DB・録音・APK）。Railway では Volume を /data に付ける
RUN mkdir -p /data && chown -R node:node /data
USER node

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
