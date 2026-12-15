# Spike: sandbox-sdk's E2B adapter against our E2B Embed

2026-11-20. A throwaway check of whether `@opencoredev/sandbox-sdk` 1.1.0
(`@opencoredev/sandbox-sdk/e2b`) can drive the E2B Embed that today's sbx runs on
the Hetzner host. Script: [`embed-sandbox-sdk.script.ts`](embed-sandbox-sdk.script.ts).

**Verdict: it works.** Create, commands, files, named processes, pause and resume,
reconnect, list by label and template builds all pass against Embed unchanged. Two
things don't work as-is, both about addressing: the preview URL the SDK builds, and
port readiness, which depends on that URL. Neither blocks sbx-next. Both have a
config-side workaround, and upstream fixes would be small (see the end of this doc).

## Setup

- **Host:** the live production sbx (Hetzner, 32 cores, 125 GB RAM). Disk before the run:
  826 GB free on `/` (and `/var/lib/e2b`, same filesystem), so the template step ran.
- **Embed:** the API on `http://127.0.0.1:3000` and client-proxy on `http://127.0.0.1:3002`.
  Both listen on loopback only and Embed has **no domain** (`E2B_DOMAIN` is unset). The
  API returns `domain: null` for sandboxes.
- **How today's sbx connects** (`control/sbx_control/runtime/embed/__init__.py`,
  `runtime/e2b/__init__.py`): the E2B Python SDK with `api_url=E2B_API_URL`,
  `sandbox_url=E2B_SANDBOX_URL` and the API key, all from `/etc/sbx/runtime.env`. That file
  holds `E2B_API_KEY`, `E2B_API_URL` and `E2B_SANDBOX_URL`. App traffic goes to client-proxy
  with `E2b-Sandbox-Id` and `E2b-Sandbox-Port` headers (and `Host:
  <port>-<id>.e2b.sandboxes.internal`).
- **How the spike ran:** a temporary folder `/root/spike-sdk-tmp-*` on the host, with
  `npm i @opencoredev/sandbox-sdk@1.1.0` and `node spike.ts` run inside a `node:24`
  container (Node 24.22.3), with `--network host --env-file /etc/sbx/runtime.env`. The key
  went straight from the file into the container's environment. It was never printed and
  never left the box. Afterwards the folder and the `node:24` image were deleted.
- **Adapter config:** `e2b({ domain: "e2b.sandboxes.internal", template: "sbx-base-3a065d4d" })`
  plus the env vars `E2B_API_URL` and `E2B_SANDBOX_URL` (see finding 1). `sbx-base-3a065d4d`
  is sbx's newest base image (2 vCPU, 4 GB) and was used read-only.
- **Labels:** `{ spike: "spike-sdk-mwo6bkgi" }`. The SDK adds `sandbox-sdk: "1"` itself.

## Results

| # | Step | Result | Detail |
|---|------|--------|--------|
| 2 | Connect (`listSandboxes`) | PASS | 30 ms |
| 3 | Create from `sbx-base-3a065d4d` | PASS | 107 ms |
| 4a | Run a command | PASS | `Linux 6.1.177+`, user `root`, cwd `/workspace` |
| 4b | Write, read and list a file | PASS | `/workspace/spike/hello.txt` read back exactly |
| 5a | `start("…http.server 8080", { name: "web", ready: { port: 8080 } })` | **FAIL** | timed out after 20 s; see finding 2 |
| 5b | Same with `ready: { log: /Serving HTTP/ }` | PASS | ready in 1.1 s, `status=running` |
| 5c | The port answers inside the sandbox | PASS | HTTP 200 from `127.0.0.1:8080` |
| 6a | `box.preview(8080)` | PASS (URL only) | `https://8080-<id>.e2b.sandboxes.internal`, no headers. With `waitMs`, `port_not_ready` |
| 6b | Fetch the preview URL as returned | **FAIL** | `ENOTFOUND 8080-<id>.e2b.sandboxes.internal` |
| 6c | Client-proxy, `Host` header only | **FAIL** | HTTP 400 (the script logged it as ok; the status is what counts) |
| 6d | Client-proxy, `E2b-Sandbox-Id`/`-Port` headers | PASS | HTTP 200 |
| 7a | `box.pause()` | PASS | 60 ms; the API reports `paused` |
| 7b | `box.resume()` | PASS | 263 ms; the API reports `running` |
| 7c | The file survived | PASS | |
| 7d | The process survived | PASS | `web` is `running`, port answers 200 |
| 7e | `connectSandbox(id)` and read | PASS | |
| 8 | `listSandboxes({ labels })` | PASS | 1 sandbox, labels intact |
| 9a | `buildTemplate({ image: "ubuntu:24.04", run: ["echo ok"] })` | PASS | 3.2 s ("Build finished, took 2s") |
| 9b | Create from the built template | PASS | `Ubuntu 24.04.5 LTS`, then destroyed |
| 10 | Delete everything, list again | PASS | see Cleanup |

Pause and resume took 60 ms and 263 ms, which is fast for a 4 GB VM. The API reported
`paused`, and the process was still serving after the resume, so the state really
round-tripped. Embed's API build (`sbx-api-checkpoints`) probably snapshots
asynchronously after it answers. If sbx-next relies on pause timing, measure it under load.

## Findings

### 1. Endpoint config only through process env vars (works, but global)

`E2BOptions` has `apiKey`, `domain` and `template`, but no `apiUrl` or `sandboxUrl`. The
adapter builds `https://api.<domain>` and `https://49983-<id>.<domain>`, which doesn't fit
Embed: it serves plain HTTP on loopback ports and has no domain. The adapter does read
**`process.env.E2B_API_URL`** for the API plane and **`process.env.E2B_SANDBOX_URL`** for
the envd plane, and it sends `e2b-sandbox-id` and `e2b-sandbox-port: 49983` on every envd
request. That's exactly what client-proxy needs, so with those two env vars everything
else worked. The catch is that they're undocumented and process-wide, so one process can't
have two E2B providers with different endpoints (say Embed and E2B Cloud). Today's Python
backend avoids the same problem on purpose by passing a per-instance `ConnectionConfig`.

### 2. Port readiness goes through the preview URL

`start(…, { ready: { port } })` and `{ ready: { http } }` both poll **`box.preview(port)`**
from the caller's side. They don't probe from inside the sandbox. On Embed the preview URL
doesn't resolve (finding 3), so readiness never arrives and `start` times out with
`SandboxError [timeout]: Process is still running but readiness timed out`, even though the
server was listening (5c). `ready: { log }` works. So does sbx's own readiness: a
`box.run("curl …127.0.0.1:<port>")` loop inside the sandbox.

### 3. The preview URL is `https://<port>-<id>.<domain>`, fixed

The SDK always returns `https://<port>-<id>.<domain>`. The domain comes from the API
response, or from the configured one when the API returns `null`, as Embed does. The URL
*shape* matches Embed's client-proxy host routing (`<port>-<id>.e2b.sandboxes.internal`),
but:

- the URL is HTTPS, and nothing resolves that name or terminates TLS for it (6b);
- client-proxy without a configured domain answered **400** to `Host`-only routing (6c).
  It routes on the `E2b-Sandbox-Id` and `E2b-Sandbox-Port` headers (6d), as sbx's
  `embed/proxy.py` already does. That proxy notes Embed honors routing only for an IP or
  `localhost` Host, or the headers.

Embed sandboxes are public (no traffic token), so `preview.headers` is empty.

## What sbx-next needs

- **Config (now, no code):** set `E2B_API_URL` and `E2B_SANDBOX_URL` in the runtime
  process's env, from `runtime.env` as today, and pass `apiKey` and `template` explicitly.
  Run one E2B backend per process, or fix this upstream before a second E2B backend appears.
- **Readiness:** don't use `ready: { port | http }` on Embed. Use `ready: { log }`, or
  sbx's own in-guest probe (`box.run` with curl in a loop), which also matches today's
  health checks.
- **App traffic:** don't use `box.preview()` on Embed. sbx-next's ingress keeps routing to
  client-proxy `127.0.0.1:3002` with `E2b-Sandbox-Id` and `E2b-Sandbox-Port`, as
  `embed/proxy.py` does today. sbx owns the public hostnames anyway.
- **Upstream fixes worth sending to sandbox-sdk** (small, all in `providers/e2b`; opened 2026-11-20):
  1. `apiUrl` and `sandboxUrl` options on `e2b()`, falling back to the env vars, to match
     the E2B SDKs' `ConnectionConfig`. [opencoredev/sandbox-sdk#69](https://github.com/opencoredev/sandbox-sdk/issues/69)
  2. A way to override preview URLs: a `previewUrl(port, sandboxId)` hook or an
     `{ url, headers }` builder, so self-hosted setups can return a proxy URL with routing
     headers. [opencoredev/sandbox-sdk#70](https://github.com/opencoredev/sandbox-sdk/issues/70)
  3. Port readiness probed inside the sandbox (or as a fallback to it), so it doesn't
     depend on preview reachability. [opencoredev/sandbox-sdk#71](https://github.com/opencoredev/sandbox-sdk/issues/71)
  4. `deleteTemplate` next to `buildTemplate`. The spike deleted its template with
     `provider.api.request("DELETE", "/templates/{id}")`, which worked. [opencoredev/sandbox-sdk#72](https://github.com/opencoredev/sandbox-sdk/issues/72)
- **No own provider needed.** Everything sbx-next uses works through the adapter. The
  gaps above are addressing only, and the env-var config plus sbx's own ingress and
  readiness cover them until upstream catches up.

## Cleanup

The script's `finally` destroyed every sandbox carrying the spike label or created by the
run (`i2thaahmjwlt2vjc93gg4`; `imlwqqit9duy5d5r1xzg9` was destroyed in step 9b) and deleted
template `3zl70t9ejvwwvvu0nwjn` (`spike-sdk-mwo6bkgi-tpl`). It then listed again through the
SDK and the raw API: nothing was left.

Checked independently on the host afterwards with Embed's API:

- **Sandboxes:** the same 2 paused sandboxes as before the run (neither a spike sandbox,
  neither touched).
- **Templates:** 25, the same as before, none with "spike" in it.
- **Leftovers:** no spike container. `/root/spike-sdk-tmp-*` and the `node:24` image were
  removed. Disk is 824 GB free.

No container was restarted or recreated, and nothing was installed system-wide.

## Not tested

- E2B Cloud or a domain-configured Embed, where the preview URL might resolve.
- `snapshot()` and `createSandbox({ from: snapshotId })`, network policy, `terminal()`,
  `idleTimeoutMs`/auto-pause.
- Concurrency and load: one sandbox at a time only.
- Template builds that use `COPY` or files (only `RUN`), and large images.
