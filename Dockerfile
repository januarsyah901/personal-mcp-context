# Stage 1: Build
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build

# Stage 2: Run
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist

# Create default storage and logs structure
RUN mkdir -p /app/.context

ENV PORT=3031
ENV CONTEXT_ROOT_DIR=/app/.context

EXPOSE 3031
CMD ["npm", "start"]
