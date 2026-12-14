# syntax=docker/dockerfile:1
# mental-health: private form-filling tool, served by a small Node stdlib server.
# Box contract rules 1–4, 12: distroless, uid 10001, read-only rootfs, state only on the /data volume,
# base images pinned by digest.

FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS build
WORKDIR /src
# Dependencies first: frozen lockfile, no install scripts, nothing younger than 7 days (.npmrc).
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit
COPY public ./public
COPY scripts ./scripts
COPY server ./server
COPY test ./test
COPY eval ./eval
# build = public/ + pdf-lib (hash-checked) into dist/ + brotli/gzip twins; then the tests
RUN npm run build && npm test && mkdir -p /data-empty/forms
# What the server runs with: the Claude SDK and its dependencies only. pdf-lib and pdf.js are
# devDependencies: the build copies them (hash-checked) into dist/vendor for the browser.
WORKDIR /prod
RUN cp /src/package.json /src/package-lock.json /src/.npmrc ./ && npm ci --omit=dev --omit=optional --no-audit

FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="mental-health" \
      org.opencontainers.image.description="Private single-user tool: paper forms made fillable, original PDF filled in" \
      org.opencontainers.image.source="https://github.com/pazka/mental-health" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
ENV NODE_ENV=production APP_VERSION=${VERSION}
COPY --from=build /src/server /app/server
COPY --from=build /src/dist /app/dist
COPY --from=build /prod/node_modules /app/node_modules
# /data is the named volume (the owner's forms); created here so a fresh volume is owned by 10001
COPY --from=build --chown=10001:10001 /data-empty /data
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "/app/server/healthcheck.js"]
# Node permission model: the server may read /app, read and write /data only, and use the network
# (it must listen, and stage 2 calls api.anthropic.com); nothing else (no child processes, no workers,
# no native addons). The distroless entrypoint is /nodejs/bin/node.
CMD ["--permission", "--allow-fs-read=/app/", "--allow-fs-read=/data/", "--allow-fs-write=/data/", "--allow-net", "/app/server/main.js"]
