# syntax=docker/dockerfile:1
# =============================================================================
# WitchHutBot — first-party BotFather-like bot (long polling).
#
# Only the bot-sdk and witchhut-bot workspaces are installed, keeping the
# runtime image small enough for the 1 GB VPS.
# =============================================================================
FROM --platform=$BUILDPLATFORM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json turbo.json ./
COPY scripts/ ./scripts/
COPY apps/web/package.json ./apps/web/
COPY apps/docs/package.json ./apps/docs/
COPY apps/dev-dashboard/package.json ./apps/dev-dashboard/
COPY apps/witchhut-bot/package.json ./apps/witchhut-bot/
COPY packages/bot-sdk/package.json ./packages/bot-sdk/

RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace=@gomo6/witchhut-bot --workspace=@gomo6/bot --include-workspace-root=false

COPY packages/bot-sdk/ ./packages/bot-sdk/
COPY apps/witchhut-bot/ ./apps/witchhut-bot/

RUN npm run build --workspace=@gomo6/bot && npm run build --workspace=@gomo6/witchhut-bot

FROM --platform=$TARGETPLATFORM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/bot-sdk/package.json ./packages/bot-sdk/package.json
COPY --from=builder /app/packages/bot-sdk/node_modules ./packages/bot-sdk/node_modules
COPY --from=builder /app/packages/bot-sdk/dist ./packages/bot-sdk/dist
COPY --from=builder /app/apps/witchhut-bot/package.json ./apps/witchhut-bot/package.json
COPY --from=builder /app/apps/witchhut-bot/dist ./apps/witchhut-bot/dist

USER node
CMD ["node", "apps/witchhut-bot/dist/index.js"]
