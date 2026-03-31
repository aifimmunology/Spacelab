# Multi-stage Dockerfile for deck.gl demo with Vite + Express + Bun

ARG APP_PATH=/home/workspace

# Stage 1: Build frontend with Vite
FROM oven/bun:1 AS builder

ARG APP_PATH

# Copy source files
COPY "${APP_PATH}/" "${APP_PATH}/"

# Copy and merge package dependencies
COPY package.json merge_dependencies.js ./
RUN node merge_dependencies.js "${APP_PATH}"

WORKDIR "${APP_PATH}"

# Install all dependencies (including devDependencies for build)
RUN bun install

# Copy other build files
COPY tsconfig.json tsconfig.node.json vite.config.ts ./

# Install typescript for running tsc
RUN bun install -g typescript

# Build frontend with Vite
RUN bun run build

# Stage 2: Production runtime with Bun
FROM oven/bun:1-alpine

ARG APP_PATH

WORKDIR "${APP_PATH}"

# Copy package files and bun lockfile generated from builder stage
COPY --from=builder "${APP_PATH}/package.json" "${APP_PATH}/bun.lock*" ./

# Install dependencies
RUN bun install --production --frozen-lockfile

# Copy built frontend from builder stage
COPY --from=builder "${APP_PATH}/dist" ./dist

COPY "${APP_PATH}/public/" ./public/
COPY "${APP_PATH}/dataset_config.json" .

# Copy server file
COPY server.js tsconfig.json tsconfig.node.json vite.config.ts ./

# Health check using Bun
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://localhost:3000/health').then(r => process.exit(r.status === 200 ? 0 : 1))"

# Start the Express server with Bun
CMD ["bun", "run", "server.js"]