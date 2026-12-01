# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS runtime
# git is required by the secrets check: it lists the files to scan with
# `git ls-files`, so a committed .env is audited even when .gitignore
# also matches it.
RUN apk add --no-cache git
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN addgroup -S pd && adduser -S pd -G pd && chown -R pd:pd /app
USER pd
# One-shot CLI: there is no server to probe, so the honest healthcheck
# is NONE. It is explicit so the tool's own ci/docker-no-healthcheck
# rule has an answer instead of a missing instruction.
HEALTHCHECK NONE
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["check", "/repo"]
