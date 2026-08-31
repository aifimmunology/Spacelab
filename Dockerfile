# Multi-stage Dockerfile for the spatial-data-explorer (Vite + Express + Bun)

# Stage 1: Build frontend with Vite
FROM oven/bun:1 AS builder

WORKDIR /app

# Install dependencies first so the layer caches across source-only changes
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Copy build configuration and source
COPY tsconfig.json tsconfig.build.json tsconfig.node.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src

# Typecheck (tsc) and build the frontend (vite)
RUN bun run build

# Stage 2: Production runtime with Bun
FROM oven/bun:1-alpine

WORKDIR /app

# Install production dependencies only, from the same lockfile
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile

# Copy built frontend from builder stage
COPY --from=builder /app/dist ./dist

# Copy server file
COPY server.js ./

# Health check using Bun
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://localhost:3000/health').then(r => process.exit(r.status === 200 ? 0 : 1))"

# Start the Express server with Bun
CMD ["bun", "run", "server.js"]
