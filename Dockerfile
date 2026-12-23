# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

FROM node:22-alpine AS runtime
# Runtime only needs node: take fixed Alpine packages and drop npm and its bundled modules, which the
# image scan would otherwise report.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
# pnpm is only needed for this step. It and its download cache must not stay: the scan reports them.
RUN pnpm install --frozen-lockfile --prod \
  && corepack disable && rm -rf /usr/local/lib/node_modules/corepack /root/.cache /root/.local
COPY --from=build /app/dist ./dist
COPY data ./data
RUN mkdir -p reports && chown -R node:node /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "dist/cli.js", "serve"]
