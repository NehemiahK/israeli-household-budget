FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production BUDGET_DATA_DIR=/data BUDGET_KEY_DIR=/key BUDGET_HOST=0.0.0.0
COPY package.json package-lock.json ./
COPY vendor ./vendor
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
  && install -d -o node -g node -m 700 /data /key
COPY src ./src
USER node
VOLUME ["/data", "/key"]
EXPOSE 8321
HEALTHCHECK --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8321) + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/app.ts"]
