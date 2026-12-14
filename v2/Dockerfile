# Tara v2 — production image. Multi-stage: dependencies, then a slim non-root runtime.
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 HF_HOME=/app/.cache
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY db ./db
COPY public ./public
# Bake the embedding model into the image so pods start without downloading it.
# (placeholder values only satisfy the config check during the build; real ones come from the environment at run time)
RUN LLM_API_KEY=build-placeholder ADMIN_TOKEN=build-placeholder node -e "import('./src/retrieval/embed.ts').then(m => m.warmEmbedder())"
RUN chown -R node:node /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "node src/db/migrate.ts && node src/server.ts"]
