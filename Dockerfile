FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY package*.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci
FROM base AS api
COPY backend backend
RUN npm run generate && npm run build -w backend
USER node
CMD ["npm","start"]
FROM base AS web-build
COPY frontend frontend
COPY backend/src/cricket.ts backend/src/cricket.ts
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build -w frontend
FROM nginx:alpine AS web
COPY infra/default.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /srv/frontend/out /usr/share/nginx/html
