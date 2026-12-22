FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci

COPY . .
RUN npm run build -w apps/api
RUN npm prune --omit=dev

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache libstdc++

COPY --chown=node:node --from=build /app/package.json ./package.json
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --chown=node:node --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --chown=node:node --from=build /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node --from=build /app/apps/api/scripts/migrate-prod.mjs ./apps/api/scripts/migrate-prod.mjs
COPY --chown=node:node --from=build /app/apps/api/scripts/create-admin-prod.mjs ./apps/api/scripts/create-admin-prod.mjs
COPY --chown=node:node --from=build /app/apps/api/scripts/reset-privileged-mfa-prod.mjs ./apps/api/scripts/reset-privileged-mfa-prod.mjs
COPY --chown=node:node --from=build /app/database/migrations ./database/migrations

USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/main.js"]
