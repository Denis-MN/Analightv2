# The production images (P0-13, D-76, NFR-07, ADR-014).
#
#   app   API, picture service, worker and migrations. One image, five commands:
#           node apps/api/dist/main.js            the API
#           node apps/api/dist/pictures/main.js   the picture service
#           node apps/worker/dist/main.js         the worker
#           node packages/db/dist/client/migrate-cli.js   migrations, as the owner
#           node apps/api/dist/platform/first-owners-cli.js   once, as the owner
#   web   the built web app, served by nginx, which also passes /api to the API
#
# Base images are pinned by digest (SEC-C-07). Alpine's own security fixes come out
# faster than new base images, so both images take them when they are built. Alpine
# signs them, and the SBOM says which versions went in. No secrets, no source, no tests, no
# dev dependencies and nothing that makes test accounts (SEC-C-44). tests/prod checks it.
#
#   docker build -f docker/Dockerfile --target app -t labflow-app .

FROM node:22-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS node

FROM node AS manifests
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY packages/pdf/package.json packages/pdf/
COPY packages/storage/package.json packages/storage/
COPY packages/tokens/package.json packages/tokens/
RUN corepack install

FROM manifests AS build
RUN pnpm install --frozen-lockfile
COPY . .

FROM build AS build-app
RUN pnpm --filter "@labflow/api..." --filter "@labflow/worker..." run build

FROM build AS build-web
RUN pnpm --filter @labflow/web run build \
 && node scripts/web-server-config.mjs /app/web.conf.template

FROM manifests AS production-modules
RUN pnpm install --frozen-lockfile --prod --filter "@labflow/api..." --filter "@labflow/worker..."

FROM node AS app
ENV NODE_ENV=production
RUN apk upgrade --no-cache
# The app never installs anything, so the package managers go: less to patch.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* /root/.npm /usr/local/bin/npm \
  /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
COPY --from=production-modules /app ./
COPY --from=build-app /app/packages/contracts/dist packages/contracts/dist
COPY --from=build-app /app/packages/storage/dist packages/storage/dist
COPY --from=build-app /app/packages/db/dist packages/db/dist
COPY --from=build-app /app/packages/db/migrations packages/db/migrations
COPY --from=build-app /app/packages/pdf/dist packages/pdf/dist
COPY --from=build-app /app/packages/pdf/fonts packages/pdf/fonts
COPY --from=build-app /app/apps/api/dist apps/api/dist
COPY --from=build-app /app/apps/api/assets apps/api/assets
COPY --from=build-app /app/apps/worker/dist apps/worker/dist
# Files belong to root. The process can read them and change none.
USER node
ENTRYPOINT ["node"]
CMD ["apps/api/dist/main.js"]

FROM nginxinc/nginx-unprivileged:stable-alpine-slim@sha256:5d8bb9437d74a600ec5dbf90c035451c724dc33eac8d3a71078f6f8612c345f6 AS web
USER root
# The base image locks an older nginx with known holes. This one comes from nginx's
# own packages, signed with the key the base image already has. The CI scan says when
# it is time for the next version.
RUN apk add --no-cache -X https://nginx.org/packages/alpine/v3.24/main nginx=1.30.9-r1 \
 && apk upgrade --no-cache && rm -f /etc/nginx/nginx.conf.apk-new
RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/*
COPY --from=build-web /app/web.conf.template /etc/nginx/templates/labflow.conf.template
COPY --from=build-web /app/apps/web/dist /usr/share/nginx/html
# API_UPSTREAM is the only setting. The filter keeps nginx's own variables as they are.
ENV API_UPSTREAM=api:3000 NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
  NGINX_ENVSUBST_FILTER=^(API_UPSTREAM|NGINX_LOCAL_RESOLVERS)$
USER 101
