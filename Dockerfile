FROM node:22.14-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Public app URL for the "Install on iPhone" QR code, baked into the client.
ARG VITE_PUBLIC_APP_URL=
ENV VITE_PUBLIC_APP_URL=$VITE_PUBLIC_APP_URL
RUN npm run build && npm run build:server
# Local photo recognition model (object type). Uses models/ from the project
# when it's there; otherwise downloads it (about 420 MB) into the image.
RUN [ -d models/Xenova ] || npm run models
# Strip dev-only compilers and bundlers (vite, esbuild, typescript, tsx) before runtime copy.
RUN npm prune --omit=dev

FROM node:22.14-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server.mjs ./server.mjs
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/models ./models

USER node

EXPOSE 3000

# PORT can be changed by the host (Render sets its own).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Run the pre-bundled server directly under node (no runtime TypeScript compiler).
CMD ["node", "server.mjs"]
