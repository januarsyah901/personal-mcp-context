# Stage 1: Build
FROM node:20-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* tsconfig.json ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY src ./src
RUN pnpm run build

# Stage 2: Run
FROM node:20-alpine
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* ./
RUN pnpm install --prod --frozen-lockfile || pnpm install --prod
COPY --from=builder /app/dist ./dist

# Create default storage and logs structure
RUN mkdir -p /app/.context

ENV PORT=3031
ENV CONTEXT_ROOT_DIR=/app/.context

EXPOSE 3031
CMD ["node", "dist/server.js"]
