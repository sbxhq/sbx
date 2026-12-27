// Spike: does @opencoredev/sandbox-sdk's E2B adapter work against our E2B Embed?
// See embed-sandbox-sdk.md next to this file for setup and results.
//
// Runs ON the Embed host, in a throwaway node:24 container with --network host, so
// Embed's loopback API (127.0.0.1:3000) and client-proxy (127.0.0.1:3002) are reachable.
// Credentials come only from the environment (docker --env-file /etc/sbx/runtime.env):
//   E2B_API_KEY, E2B_API_URL, E2B_SANDBOX_URL. Nothing here prints them.
// Inputs: SPIKE_TEMPLATE (an existing template, read-only), SPIKE_BUILD=1 to run step 9,
//         SPIKE_PROXY (client-proxy origin, default http://127.0.0.1:3002).
import {
  buildTemplate,
  connectSandbox,
  createSandbox,
  listSandboxes,
} from "@opencoredev/sandbox-sdk";
import { e2b } from "@opencoredev/sandbox-sdk/e2b";

const run = `spike-sdk-${Date.now().toString(36)}`;
const labels = { spike: run };
// Embed has no public domain; client-proxy routes <port>-<id>.e2b.sandboxes.internal
// (sbx's INTERNAL_HOST_SUFFIX) and the E2b-Sandbox-Id/-Port headers.
const domain = "e2b.sandboxes.internal";
const proxy = process.env.SPIKE_PROXY ?? "http://127.0.0.1:3002";
const template = process.env.SPIKE_TEMPLATE ?? "base";
const port = 8080;

type Result = { step: string; ok: boolean; detail: string; ms: number };
const results: Result[] = [];
const created = { sandboxes: new Set<string>(), templates: new Set<string>() };

const say = (line: object) => console.log(JSON.stringify(line));
const errText = (e: unknown) => {
  if (e && typeof e === "object") {
    const o = e as { name?: string; code?: string; message?: string; cause?: unknown };
    return `${o.name ?? "Error"}${o.code ? ` [${o.code}]` : ""}: ${o.message ?? String(e)}${
      o.cause ? ` (cause: ${typeof o.cause === "string" ? o.cause : JSON.stringify(o.cause)})` : ""
    }`;
  }
  return String(e);
};

async function step<T>(name: string, fn: () => Promise<[T, string]>): Promise<T | undefined> {
  const t = Date.now();
  try {
    const [value, detail] = await fn();
    results.push({ step: name, ok: true, detail, ms: Date.now() - t });
    say({ step: name, ok: true, detail, ms: Date.now() - t });
    return value;
  } catch (e) {
    const detail = errText(e);
    results.push({ step: name, ok: false, detail, ms: Date.now() - t });
    say({ step: name, ok: false, detail, ms: Date.now() - t });
    return undefined;
  }
}

const provider = e2b({ domain, template });

async function main() {
  say({ run, template, domain, proxy, build: process.env.SPIKE_BUILD === "1" });

  // 2. Connect: the adapter does no I/O at construction, so list as the first call.
  await step("2 connect (list sandboxes)", async () => {
    const all = await listSandboxes(provider);
    return [all, `API answered; ${all.length} sandbox(es) carry the sandbox-sdk label`];
  });

  // 3. Create from the existing base template.
  const box = await step("3 create from template", async () => {
    const b = await createSandbox(provider, { labels, timeoutMs: 20 * 60_000, ports: [port] });
    created.sandboxes.add(b.id);
    return [b, `sandbox ${b.id} from ${template}`];
  });
  if (!box) return;

  // 4. Command, file write/read/list.
  await step("4a run command", async () => {
    const r = await box.run("uname -sr && id -un && pwd && (command -v python3 curl || true)");
    if (!r.ok) throw new Error(`exit ${r.exitCode}: ${r.output}`);
    return [r, r.stdout.trim().replace(/\n/g, " | ")];
  });
  await step("4b files write/read/list", async () => {
    await box.files.write({ "spike/hello.txt": `hello from ${run}\n` });
    const text = await box.files.read("spike/hello.txt");
    const list = await box.files.list("spike");
    if (text !== `hello from ${run}\n`) throw new Error(`read back ${JSON.stringify(text)}`);
    return [list, `read ok; list: ${JSON.stringify(list)}`];
  });

  // 5. Named process with port readiness (goes through the preview URL), then log readiness.
  const server = `cd /tmp && exec python3 -u -m http.server ${port} --bind 0.0.0.0`;
  let readyHow = "";
  const started = await step("5a start named process, ready: {port}", async () => {
    const p = await box.start(server, { name: "web", ready: { port }, readyTimeoutMs: 20_000 });
    readyHow = "port";
    return [p, `ready=${p.ready} status=${p.status}`];
  });
  if (!started) {
    await step("5b start named process, ready: {log}", async () => {
      try {
        await box.process("web").stop();
      } catch {}
      const p = await box.start(server, {
        name: "web",
        ready: { log: /Serving HTTP/ },
        readyTimeoutMs: 20_000,
      });
      readyHow = "log";
      return [p, `ready=${p.ready} status=${p.status}`];
    });
  }
  await step("5c port answers inside the sandbox", async () => {
    const r = await box.run(
      `python3 -c "import urllib.request as u; print(u.urlopen('http://127.0.0.1:${port}/').status)"`,
    );
    if (!r.ok) throw new Error(r.output);
    return [
      r,
      `HTTP ${r.stdout.trim()} from 127.0.0.1:${port} (readiness via ${readyHow || "none"})`,
    ];
  });

  // 6. Preview URL, fetched as returned and through client-proxy.
  const preview = await step("6a box.preview(port)", async () => {
    const p = await box.preview(port, { waitMs: 5_000 }).catch(async (e) => {
      // waitMs fails when the URL does not answer; get the URL without waiting.
      say({ note: "preview with waitMs failed", error: errText(e) });
      return box.preview(port);
    });
    return [p, `url=${p.url} headers=${JSON.stringify(Object.keys(p.headers ?? {}))}`];
  });
  if (preview) {
    await step("6b fetch preview URL as returned", async () => {
      const r = await fetch(preview.url, {
        headers: preview.headers,
        signal: AbortSignal.timeout(10_000),
      });
      return [r, `HTTP ${r.status}`];
    });
    const host = new URL(preview.url).host;
    await step("6c via client-proxy, Host only", async () => {
      const r = await fetch(`${proxy}/`, {
        headers: { ...preview.headers, host },
        signal: AbortSignal.timeout(10_000),
      });
      return [r, `HTTP ${r.status} with Host ${host}`];
    });
    await step("6d via client-proxy, E2b-Sandbox-Id/-Port headers", async () => {
      const r = await fetch(`${proxy}/`, {
        headers: { ...preview.headers, "e2b-sandbox-id": box.id, "e2b-sandbox-port": String(port) },
        signal: AbortSignal.timeout(10_000),
      });
      return [r, `HTTP ${r.status}`];
    });
  }

  // 7. Pause, resume, check file and process.
  await step("7a pause", async () => {
    await box.pause();
    const info = (await listSandboxes(provider, { labels })).find((s) => s.id === box.id);
    return [info, `state after pause: ${info?.state}`];
  });
  await step("7b resume", async () => {
    await box.resume();
    const info = (await listSandboxes(provider, { labels })).find((s) => s.id === box.id);
    return [info, `state after resume: ${info?.state}`];
  });
  await step("7c file survived", async () => {
    const text = await box.files.read("spike/hello.txt");
    if (!text.includes(run)) throw new Error(`read ${JSON.stringify(text)}`);
    return [text, "file intact"];
  });
  await step("7d process survived", async () => {
    const list = await box.processes();
    const r = await box.run(
      `python3 -c "import urllib.request as u; print(u.urlopen('http://127.0.0.1:${port}/').status)"`,
    );
    if (!r.ok) throw new Error(`port check failed: ${r.output}; processes=${JSON.stringify(list)}`);
    return [
      list,
      `HTTP ${r.stdout.trim()}; processes=${JSON.stringify(list.map((p: any) => ({ name: p.name, status: p.status })))}`,
    ];
  });
  await step("7e reconnect by id (connectSandbox)", async () => {
    const again = await connectSandbox(provider, box.id);
    const t = await again.files.read("spike/hello.txt");
    await again.close();
    return [t, "connectSandbox + read ok"];
  });

  // 8. List by label.
  await step("8 list by label", async () => {
    const mine = await listSandboxes(provider, { labels });
    if (!mine.some((s) => s.id === box.id)) throw new Error(`not listed: ${JSON.stringify(mine)}`);
    return [
      mine,
      `${mine.length} sandbox(es): ${JSON.stringify(mine.map((s) => ({ id: s.id, state: s.state, labels: s.labels })))}`,
    ];
  });

  // 9. Build a tiny template, create from it.
  if (process.env.SPIKE_BUILD === "1") {
    const name = `${run}-tpl`;
    const tpl = await step("9a buildTemplate ubuntu:24.04 + RUN echo ok", async () => {
      let last = "";
      const info = await provider.buildTemplate(
        { name, image: "ubuntu:24.04", run: ["echo ok"] },
        { timeoutMs: 15 * 60_000, onLog: (l) => ((last = l), say({ buildLog: l.slice(0, 300) })) },
      );
      created.templates.add(info.id);
      return [
        info,
        `template ${info.id} (${info.name}) build ${info.buildId}; last log: ${last.slice(0, 120)}`,
      ];
    });
    if (tpl) {
      await step("9b create from built template", async () => {
        const b = await createSandbox(provider, { from: tpl.id, labels, timeoutMs: 10 * 60_000 });
        created.sandboxes.add(b.id);
        const r = await b.run("head -1 /etc/os-release");
        await b.destroy();
        created.sandboxes.delete(b.id);
        return [r, `${b.id}: ${r.stdout.trim()} (destroyed)`];
      });
    }
  }
}

async function cleanup() {
  // Every sandbox this run created or labeled, then every template it built.
  const ids = new Set(created.sandboxes);
  try {
    for (const s of await listSandboxes(provider, { labels })) ids.add(s.id);
  } catch (e) {
    say({ cleanup: "list failed", error: errText(e) });
  }
  for (const id of ids) {
    await step(`10 destroy sandbox ${id}`, async () => {
      const b = await connectSandbox(provider, id, { recoverSecrets: false }).catch(
        () => undefined,
      );
      if (b) await b.destroy();
      else await provider.api.request("DELETE", `/sandboxes/${id}`);
      return [null, "destroyed"];
    });
  }
  for (const id of created.templates) {
    await step(`10 delete template ${id}`, async () => {
      await provider.api.request("DELETE", `/templates/${id}`);
      return [null, "deleted"];
    });
  }
  await step("10 verify nothing left", async () => {
    const left = await listSandboxes(provider, { labels });
    const raw =
      (await provider.api.request<any[]>("GET", "/v2/sandboxes", {
        query: { state: "running,paused", metadata: `spike=${run}` },
      } as any)) ?? [];
    const templates = ((await provider.api.request<any[]>("GET", "/templates")) ?? []).filter((t) =>
      JSON.stringify(t.aliases ?? t.names ?? []).includes(run),
    );
    if (left.length || raw.length || templates.length)
      throw new Error(`left: sdk=${left.length} api=${raw.length} templates=${templates.length}`);
    return [
      null,
      "no sandbox with the spike label (SDK and raw API), no template with the spike name",
    ];
  });
}

try {
  await main();
} catch (e) {
  say({ fatal: errText(e) });
} finally {
  await cleanup();
  say({ summary: results.map((r) => `${r.ok ? "PASS" : "FAIL"} ${r.step}`) });
}
