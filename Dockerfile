FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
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
FROM nginx:alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8 AS web
COPY --from=web-build /srv/frontend/.next/script-policy.conf /etc/nginx/script-policy.conf
COPY infra/default.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /srv/frontend/out /usr/share/nginx/html

# A single public origin for hosts that run one web service and a managed database.
# Compose still targets the separate api and web stages above.
FROM api AS production
COPY --from=web-build /srv/frontend/out /srv/frontend/out
ENV HOST=0.0.0.0 NODE_ENV=production
EXPOSE 4080
CMD ["node", "backend/dist/index.js"]
