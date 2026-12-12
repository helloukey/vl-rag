# syntax=docker/dockerfile:1
# Build context: repository root.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace @vl/shared --workspace backend --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY backend backend
RUN npm -w @vl/shared run build && npm -w backend run build
# Bake the embedding model into the image so first start needs no download.
ENV MODEL_CACHE_DIR=/models
RUN node backend/dist/scripts/download-model.js

FROM build AS test
ENV NODE_ENV=test
CMD ["npm", "-w", "backend", "test"]

# Production dependencies only (no compilers, test or lint tools in the runtime image).
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev --workspace @vl/shared --workspace backend --include-workspace-root \
 && mkdir -p backend/node_modules

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production MODEL_CACHE_DIR=/models UPLOAD_TMP_DIR=/data/uploads
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=build /app/packages/shared packages/shared
COPY --from=build /app/backend/package.json backend/package.json
COPY --from=build /app/backend/dist backend/dist
COPY --from=deps /app/backend/node_modules backend/node_modules
COPY --from=build /models /models
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
WORKDIR /app/backend
EXPOSE 4000
CMD ["node", "dist/server.js"]
