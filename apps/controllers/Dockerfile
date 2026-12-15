# sbx's controllers container: the supervisor, sbx-dispatch and the vendors' pinned CLIs. Built
# from the repository's root (deploy/compose.yaml's controllers service does).

FROM oven/bun:1.4.3 AS build
WORKDIR /repo
# Dockerfile.dockerignore lets in only the manifests, the lockfile and what the two programs import.
COPY . .
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --filter @sbx/controllers
RUN cd apps/controllers && bun run build

FROM debian:bookworm-slim AS amp
ARG TARGETARCH
# Amp's CLI, pinned: its npm package for each platform holds one binary, checked against npm's hash.
ARG AMP_VERSION=0.0.1796745649-g55d1ec
ARG AMP_SHA512_ARM64=1e1bafc0559d816e29c8a7a51a1af00896826a3fc257b94f3dbe5e67f4f75bbd95d7d01810858cd1aff5cfefdabc8772025ca97e470458d70b14267b0e1bdcdb
ARG AMP_SHA512_X64=db7e7e4d054fd7018770d370c911886abea852de1c46a315079bc87b01ac52711e7b82686b7b0f5c30017e8278796892d43c3667592cf74a87e27212f15e1417
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) platform=linux-x64; sha512="$AMP_SHA512_X64" ;; \
      arm64) platform=linux-arm64; sha512="$AMP_SHA512_ARM64" ;; \
      *) echo "Amp's CLI has no build for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/amp.tgz \
      "https://registry.npmjs.org/@ampcode/cli-$platform/-/cli-$platform-$AMP_VERSION.tgz"; \
    echo "$sha512  /tmp/amp.tgz" | sha512sum -c -; \
    tar -xzf /tmp/amp.tgz -C /tmp package/amp; \
    install -m 755 /tmp/package/amp /usr/local/bin/amp

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 controllers
COPY --from=amp /usr/local/bin/amp /usr/local/bin/amp
COPY --from=build /repo/apps/controllers/dist/sbx-controllers /usr/local/bin/sbx-controllers
COPY --from=build /repo/apps/controllers/dist/sbx-dispatch /usr/local/bin/sbx-dispatch
USER controllers
WORKDIR /home/controllers
ENTRYPOINT ["/usr/local/bin/sbx-controllers"]
