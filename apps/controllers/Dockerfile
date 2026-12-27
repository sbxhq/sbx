# sbx's controllers container: the supervisor, sbx-dispatch and the vendors' pinned CLIs. Built
# from the repository's root (deploy/compose.yaml's controllers service does).

FROM oven/bun:1.4.3 AS build
WORKDIR /repo
# Dockerfile.dockerignore lets in only the manifests, the lockfile and what its programs import.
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

FROM debian:bookworm-slim AS claude
ARG TARGETARCH
# Claude Code, pinned: one binary per platform, checked against the release manifest's SHA-256.
ARG CLAUDE_VERSION=2.1.352
ARG CLAUDE_SHA256_ARM64=c8cb45c2b0d99c8ff8c8d5c82bee3164a367da500de74635afb656278edf8588
ARG CLAUDE_SHA256_X64=8bc94a846d365351c589c3e249b3c15de0f4fa7b17e32b903ad137d9cfdfa2fa
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) platform=linux-x64; sha256="$CLAUDE_SHA256_X64" ;; \
      arm64) platform=linux-arm64; sha256="$CLAUDE_SHA256_ARM64" ;; \
      *) echo "Claude Code has no build for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/claude \
      "https://downloads.claude.ai/claude-code-releases/$CLAUDE_VERSION/$platform/claude"; \
    echo "$sha256  /tmp/claude" | sha256sum -c -; \
    install -m 755 /tmp/claude /usr/local/bin/claude

FROM debian:bookworm-slim AS cursor
ARG TARGETARCH
# Cursor's agent CLI, pinned: one package per platform, a bash launcher with its own Node, checked
# against the SHA-256 sbx recorded for it.
ARG CURSOR_VERSION=2026.12.15-99da7c2
ARG CURSOR_SHA256_ARM64=9a0046ecf1269b3f58e2254ac2329f2694e40c6ecc1829434597f0bf8bf37c3c
ARG CURSOR_SHA256_X64=af67770ce88e20bd9271acf9f72f2b734aa8a1b4d2d3b557691358ced1c46343
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) platform=x64; sha256="$CURSOR_SHA256_X64" ;; \
      arm64) platform=arm64; sha256="$CURSOR_SHA256_ARM64" ;; \
      *) echo "Cursor's agent CLI has no build for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/cursor-agent.tgz \
      "https://downloads.cursor.com/lab/$CURSOR_VERSION/linux/$platform/agent-cli-package.tar.gz"; \
    echo "$sha256  /tmp/cursor-agent.tgz" | sha256sum -c -; \
    mkdir -p /opt/cursor-agent; \
    tar -xzf /tmp/cursor-agent.tgz -C /opt/cursor-agent --strip-components=1

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 controllers
COPY --from=amp /usr/local/bin/amp /usr/local/bin/amp
COPY --from=build /repo/apps/controllers/dist/sbx-controllers /usr/local/bin/sbx-controllers
COPY --from=claude /usr/local/bin/claude /usr/local/bin/claude
COPY --from=build /repo/apps/controllers/dist/sbx-dispatch /usr/local/bin/sbx-dispatch
COPY --from=cursor /opt/cursor-agent /opt/cursor-agent
# sbx's own controller for Devin's outposts (DevinController), which has no CLI of its own to run.
COPY --from=build /repo/apps/controllers/dist/sbx-devin-outposts /usr/local/bin/sbx-devin-outposts
# Cursor's controller runs the hook for each claim (CursorController).
COPY --from=build --chmod=755 /repo/apps/controllers/src/controller/cursor/spawn-worker.sh \
    /usr/local/lib/sbx/cursor-hooks/spawn-worker
# Claude's orchestrator runs the hooks directory's spawn-runner for each session (ClaudeController).
RUN mkdir -p /usr/local/lib/sbx/claude-hooks \
    && ln -s /usr/local/bin/sbx-dispatch /usr/local/lib/sbx/claude-hooks/spawn-runner \
    && ln -s /opt/cursor-agent/cursor-agent /usr/local/bin/cursor-agent
USER controllers
WORKDIR /home/controllers
ENTRYPOINT ["/usr/local/bin/sbx-controllers"]
