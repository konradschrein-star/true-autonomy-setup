FROM node:22-bookworm-slim AS base

# Install Debian novnc package so embedded HTML5 noVNC works out-of-the-box in Docker
RUN apt-get update \
  && apt-get install -y --no-install-recommends novnc ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable && COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack prepare pnpm@10.29.3 --activate

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/server/package.json ./packages/server/
COPY packages/web/package.json ./packages/web/
COPY packages/mcp-client/package.json ./packages/mcp-client/

RUN pnpm install --frozen-lockfile

COPY packages ./packages

ARG NEXT_PUBLIC_API_URL=http://localhost:7940
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}

RUN pnpm build

ENV NODE_ENV=production
ENV NOVNC_ASSETS_DIR=/usr/share/novnc

EXPOSE 7940 7941

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:7940/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["pnpm", "--filter", "@true-autonomy/server", "start"]
