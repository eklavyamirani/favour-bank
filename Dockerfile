# favour-bank-web: the server and the static frontend for the app platform.
# Node runs the TypeScript directly (type stripping). The platform's migrate
# job runs this ENTRYPOINT with --migrate, and the preview seed with --seed.
FROM docker.io/library/node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM docker.io/library/node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY migrations/ migrations/
COPY public/ public/
COPY src/ src/
COPY --from=deps /app/node_modules/ node_modules/
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["node", "src/index.ts"]
