import * as Fs from "node:fs";

import { runArgv, runCommandLine, type VmRun, writeVmFile } from "./secrets-vm.ts";

/**
 * Providers' exec APIs, answered by the secrets oracles' VM: each fake takes the requests a
 * provider client sends for one `exec` and answers them the way the provider's API does, running
 * what the provider would run in the VM. It registers no tests.
 */

type FakeRequest = {
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
};

type FakeAnswer = {
  readonly response: Response;
  /**
   * The request's body without the script it carries for the VM to run (its stdin, or the file it
   * uploads): everything else in the request is what the provider sees besides the script.
   */
  readonly bodyBesideScript?: string;
};

export type FakeProvider = (fakeRequest: FakeRequest) => FakeAnswer;

const ignoreStdin = (_stdinBuffer: Buffer) => {};

const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const notFound = (fakeRequest: FakeRequest) =>
  json({ error: `no fake for ${fakeRequest.method} ${fakeRequest.url.pathname}` }, 404);

const bodyJson = (fakeRequest: FakeRequest): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(fakeRequest.body.toString("utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("not a JSON object");
  return Object.fromEntries(Object.entries(parsed));
};

const stringField = (fields: Record<string, unknown>, name: string) => {
  const field = fields[name];
  if (typeof field !== "string") throw new Error(`${name} is not a string`);
  return field;
};

const withoutField = (fields: Record<string, unknown>, name: string) =>
  JSON.stringify({ ...fields, [name]: "<script>" });

/** The last `bytes` bytes of an output, as a provider that cuts it in bytes answers it. */
const lastBytes = (outputBuffer: Buffer, bytes: number) =>
  outputBuffer.subarray(-bytes).toString("utf8");

const boat = (): FakeProvider => {
  const detached: Array<VmRun> = [];
  return (fakeRequest) => {
    const { pathname } = fakeRequest.url;
    if (fakeRequest.method === "PUT" && pathname.endsWith("/files")) {
      const fields = bodyJson(fakeRequest);
      const content = stringField(fields, "content");
      writeVmFile(stringField(fields, "path"), Buffer.from(content));
      return {
        response: json({
          ok: true,
          type: "file",
          success: true,
          path: stringField(fields, "path"),
          encoding: "utf8",
          size: Buffer.byteLength(content),
        }),
        bodyBesideScript: withoutField(fields, "content"),
      };
    }
    if (fakeRequest.method === "DELETE" && pathname.endsWith("/files"))
      return { response: json({ ok: true, type: "deleted", success: true }) };
    if (fakeRequest.method === "POST" && pathname.endsWith("/commands")) {
      const fields = bodyJson(fakeRequest);
      const vmRun = runCommandLine(stringField(fields, "command"));
      if (fields.detached !== true)
        return {
          response: json({
            ok: true,
            type: "command",
            success: vmRun.exitCode === 0,
            exitCode: vmRun.exitCode,
            stdout: vmRun.output.toString("utf8"),
            stderr: "",
            timedOut: false,
          }),
        };
      detached.push(vmRun);
      return {
        response: json({
          ok: true,
          type: "command",
          success: true,
          processId: detached.length,
          pid: detached.length,
          command: stringField(fields, "command"),
          startedAt: new Date(0).toISOString(),
        }),
      };
    }
    const status = /\/commands\/(\d+)$/u.exec(pathname);
    if (fakeRequest.method === "GET" && status !== null) {
      const processId = Number(status[1]);
      const vmRun = detached[processId - 1];
      if (vmRun === undefined) return { response: notFound(fakeRequest) };
      return {
        response: json({
          ok: true,
          type: "command",
          success: true,
          processId,
          status: "exited",
          running: false,
          exitCode: vmRun.exitCode,
          stdout: lastBytes(
            vmRun.output,
            Number(fakeRequest.url.searchParams.get("tailBytes") ?? vmRun.output.length),
          ),
          stderr: "",
        }),
      };
    }
    return { response: notFound(fakeRequest) };
  };
};

const DAYTONA_TOOLBOX = "https://toolbox.fake";

const daytona = (): FakeProvider => {
  const commands: Array<VmRun> = [];
  return (fakeRequest) => {
    const { pathname } = fakeRequest.url;
    if (fakeRequest.url.origin !== DAYTONA_TOOLBOX) {
      if (fakeRequest.method !== "GET") return { response: notFound(fakeRequest) };
      return {
        response: json({
          id: pathname.split("/").at(-1),
          organizationId: "organization",
          name: "sandbox",
          user: "user",
          env: {},
          labels: {},
          public: false,
          networkBlockAll: false,
          kvm: false,
          target: "us",
          cpu: 1,
          gpu: 0,
          memory: 1,
          disk: 1,
          toolboxProxyUrl: DAYTONA_TOOLBOX,
        }),
      };
    }
    if (fakeRequest.method === "POST" && pathname.endsWith("/files/upload-v2")) {
      const path = fakeRequest.url.searchParams.get("path") ?? "";
      writeVmFile(path, fakeRequest.body);
      return {
        response: json({ name: path.split("/").at(-1), path, type: "file" }),
        bodyBesideScript: "",
      };
    }
    if (fakeRequest.method === "DELETE" && pathname.endsWith("/files"))
      return { response: json({}) };
    if (fakeRequest.method === "POST" && pathname.endsWith("/process/session"))
      return { response: json({}) };
    if (fakeRequest.method === "POST" && pathname.endsWith("/exec")) {
      commands.push(runCommandLine(stringField(bodyJson(fakeRequest), "command")));
      return { response: json({ cmdId: String(commands.length) }) };
    }
    const command = /\/command\/(\d+)(\/logs)?$/u.exec(pathname);
    const vmRun = commands[Number(command?.[1]) - 1];
    if (fakeRequest.method !== "GET" || vmRun === undefined)
      return { response: notFound(fakeRequest) };
    if (command?.[2] === undefined)
      return {
        response: json({ id: command?.[1], command: "", exitCode: vmRun.exitCode }),
      };
    const output = vmRun.output.toString("utf8");
    return { response: json({ output, stdout: output, stderr: "" }) };
  };
};

/** Sleeps the fake's thread, so a job the VM runs in the background can end. */
const pause = (milliseconds: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

/**
 * Runs a read of a background job until it no longer says the job is running: the fake answers a
 * read once the job ended, as a provider does to a read sent late enough, so no oracle waits for
 * the client's own polling interval.
 */
const readWhenEnded = (read: () => VmRun, isRunning: (vmRun: VmRun) => boolean) => {
  let vmRun = read();
  for (let attempt = 0; attempt < 500 && isRunning(vmRun); attempt += 1) {
    pause(10);
    vmRun = read();
  }
  return vmRun;
};

const optionalString = (fields: Record<string, unknown>, name: string) => {
  const field = fields[name];
  if (typeof field === "string") return field;
  return "";
};

const argvField = (fields: Record<string, unknown>, name: string) => {
  const field = fields[name];
  if (!Array.isArray(field)) throw new Error(`${name} is not an array`);
  return field.map(String);
};

const instabox = (): FakeProvider => (fakeRequest) => {
  if (fakeRequest.method !== "POST" || !fakeRequest.url.pathname.endsWith("/exec"))
    return { response: notFound(fakeRequest) };
  const fields = bodyJson(fakeRequest);
  const argv = argvField(fields, "argv");
  const stdin = Buffer.from(optionalString(fields, "stdin"));
  const vmRun = readWhenEnded(
    () => runArgv(argv, stdin),
    (read) => read.output.toString("utf8").startsWith("running"),
  );
  return {
    response: json({ stdout: vmRun.output.toString("utf8"), stderr: "", exitCode: vmRun.exitCode }),
    bodyBesideScript: withoutField(fields, "stdin"),
  };
};

/** One Connect envelope: a flags byte, the length, then the JSON. */
const envelope = (message: object, flags = 0) => {
  const payload = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(5);
  header.writeUInt8(flags, 0);
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
};

/** An output cut into pieces of `chunkBytes`, as a stream delivers it: a character may straddle two. */
const chunksOf = (outputBuffer: Buffer, chunkBytes: number) => {
  const chunks: Array<Buffer> = [];
  for (let offset = 0; offset < outputBuffer.length; offset += chunkBytes)
    chunks.push(outputBuffer.subarray(offset, offset + chunkBytes));
  return chunks;
};

const e2b = ({ chunkBytes }: FakeOptions): FakeProvider => {
  /** Where the started process waits for the stdin its client sends next. */
  let receiveStdin = ignoreStdin;
  return (fakeRequest) => {
    const { pathname } = fakeRequest.url;
    if (fakeRequest.method === "GET" && pathname.startsWith("/sandboxes/"))
      return {
        response: json({
          templateID: "template",
          sandboxID: pathname.split("/").at(-1),
          clientID: "client",
          startedAt: new Date(0).toISOString(),
          endAt: new Date(0).toISOString(),
          envdVersion: "0.2.0",
          envdAccessToken: "envd-token",
          domain: "e2b.fake",
          cpuCount: 1,
          memoryMB: 512,
          diskSizeMB: 512,
          state: "running",
          pausedRetentionSeconds: null,
          expiresAt: null,
        }),
      };
    if (pathname === "/process.Process/Start") {
      const started: { readonly argv: ReadonlyArray<string> } = startedProcessOf(fakeRequest);
      const { promise: stdin, resolve } = Promise.withResolvers<Buffer>();
      receiveStdin = resolve;
      const body = new ReadableStream<Uint8Array>({
        start: async (controller) => {
          controller.enqueue(envelope({ event: { start: { pid: 1 } } }));
          const vmRun = runArgv(started.argv, await stdin);
          for (const chunk of chunksOf(vmRun.output, chunkBytes))
            controller.enqueue(envelope({ event: { data: { stdout: chunk.toString("base64") } } }));
          controller.enqueue(
            envelope({
              event: { end: { exitCode: vmRun.exitCode, exited: true, status: "exit" } },
            }),
          );
          controller.enqueue(envelope({}, 2));
          controller.close();
        },
      });
      return {
        response: new Response(body, { headers: { "content-type": "application/connect+json" } }),
      };
    }
    if (pathname === "/process.Process/SendInput") {
      const fields = bodyJson(fakeRequest);
      const input = fields.input;
      if (typeof input !== "object" || input === null || !("stdin" in input))
        return { response: json({ code: "invalid_argument" }, 400) };
      receiveStdin(Buffer.from(String(input.stdin), "base64"));
      return { response: json({}), bodyBesideScript: withoutField(fields, "input") };
    }
    return { response: notFound(fakeRequest) };
  };
};

const startedProcessOf = (fakeRequest: FakeRequest) => {
  const message: unknown = JSON.parse(fakeRequest.body.subarray(5).toString("utf8"));
  if (typeof message !== "object" || message === null || !("process" in message))
    throw new Error("no process to start");
  const { process } = message;
  if (typeof process !== "object" || process === null || !("cmd" in process))
    throw new Error("no command to start");
  if (!("args" in process) || !Array.isArray(process.args)) return { argv: [String(process.cmd)] };
  return { argv: [String(process.cmd), ...process.args.map(String)] };
};

const SUPERSERVE_DATA_PLANE = "https://data-plane.fake";

/** A text cut into pieces of `chunkBytes` characters, as JSON events carry it. */
const textChunksOf = (text: string, chunkBytes: number) => {
  const characters = Array.from(text);
  const chunks: Array<string> = [];
  for (let offset = 0; offset < characters.length; offset += chunkBytes)
    chunks.push(characters.slice(offset, offset + chunkBytes).join(""));
  return chunks;
};

const superserve =
  ({ chunkBytes }: FakeOptions): FakeProvider =>
  (fakeRequest) => {
    const { pathname } = fakeRequest.url;
    if (fakeRequest.url.origin !== SUPERSERVE_DATA_PLANE) {
      if (fakeRequest.method !== "GET") return { response: notFound(fakeRequest) };
      return {
        response: json({
          id: pathname.split("/").at(-1),
          status: "active",
          endpoint: SUPERSERVE_DATA_PLANE,
          access_token: "access-token",
        }),
      };
    }
    if (fakeRequest.method === "POST" && pathname === "/files") {
      writeVmFile(fakeRequest.url.searchParams.get("path") ?? "", fakeRequest.body);
      return { response: json({}), bodyBesideScript: "" };
    }
    if (fakeRequest.method === "POST" && pathname === "/exec")
      return { response: json({ exit_code: 0 }) };
    if (fakeRequest.method !== "POST" || pathname !== "/exec/stream")
      return { response: notFound(fakeRequest) };
    const fields = bodyJson(fakeRequest);
    const vmRun = runArgv([stringField(fields, "command"), ...argvField(fields, "args")]);
    const events = textChunksOf(vmRun.output.toString("utf8"), chunkBytes).map(
      (stdout) => `data: ${JSON.stringify({ stdout })}\n\n`,
    );
    events.push(`data: ${JSON.stringify({ finished: true, exit_code: vmRun.exitCode })}\n\n`);
    return {
      response: new Response(events.join(""), {
        headers: { "content-type": "text/event-stream" },
      }),
    };
  };

const sailboxes = ({ chunkBytes }: FakeOptions): FakeProvider => {
  let stdin = Buffer.alloc(0);
  let receiveStdin = ignoreStdin;
  return (fakeRequest) => {
    const { pathname, searchParams } = fakeRequest.url;
    if (fakeRequest.method === "PUT" && pathname.endsWith("/exec/-/stdin")) {
      stdin = Buffer.concat([stdin, fakeRequest.body]);
      if (searchParams.get("eof") === "true") receiveStdin(stdin);
      return {
        response: json({ accepted_through: stdin.length }),
        bodyBesideScript: "",
      };
    }
    if (fakeRequest.method !== "POST" || !pathname.endsWith("/exec"))
      return { response: notFound(fakeRequest) };
    const argv = argvField(bodyJson(fakeRequest), "command");
    const { promise: received, resolve } = Promise.withResolvers<Buffer>();
    receiveStdin = resolve;
    const body = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        controller.enqueue(ndjsonLine({ type: "started", exec_request_id: "exec-1" }));
        const vmRun = runArgv(argv, await received);
        for (const chunk of chunksOf(vmRun.output, chunkBytes))
          controller.enqueue(ndjsonLine({ type: "stdout", data: chunk.toString("base64") }));
        controller.enqueue(
          ndjsonLine({ type: "exit", status: "exited", return_code: vmRun.exitCode }),
        );
        controller.close();
      },
    });
    return {
      response: new Response(body, { headers: { "content-type": "application/x-ndjson" } }),
    };
  };
};

/** A command Beam waits for ends in its answer; one it doesn't wait for is read by its pid. */
const beam = (): FakeProvider => {
  const started: Array<VmRun> = [];
  return (fakeRequest) => {
    const { pathname, searchParams } = fakeRequest.url;
    if (pathname.endsWith("/workspace/current"))
      return { response: json({ external_id: "workspace-1" }) };
    if (pathname.endsWith("/vm/workspace-1/sandbox-1"))
      return {
        response: json({ id: "sandbox-1", status: "running", container_id: "boot-1", spec: {} }),
      };
    if (pathname.endsWith("/boot-1/files/upload")) {
      const fields = bodyJson(fakeRequest);
      const content = Buffer.from(stringField(fields, "data"), "base64");
      writeVmFile(stringField(fields, "containerPath"), content);
      return { response: json({ ok: true }), bodyBesideScript: withoutField(fields, "data") };
    }
    if (pathname.endsWith("/boot-1/exec")) {
      const fields = bodyJson(fakeRequest);
      const vmRun = runCommandLine(stringField(fields, "command"));
      started.push(vmRun);
      const pid = started.length;
      if (fields.wait !== true) return { response: json({ ok: true, pid }) };
      return {
        response: json({
          ok: true,
          pid,
          done: true,
          exitCode: vmRun.exitCode,
          stdout: vmRun.output.toString("utf8"),
        }),
      };
    }
    const vmRun = started[Number(searchParams.get("pid")) - 1];
    if (vmRun === undefined) return { response: notFound(fakeRequest) };
    if (pathname.endsWith("/boot-1/status"))
      return { response: json({ ok: true, exitCode: vmRun.exitCode }) };
    return { response: json({ ok: true, stdout: vmRun.output.toString("utf8") }) };
  };
};

/** Sprites' exec answer: frames of a stream id and bytes, the exit code's frame last. */
const spritesAnswer = (vmRun: VmRun, chunkBytes: number) =>
  new Response(
    Buffer.concat([
      ...chunksOf(vmRun.output, chunkBytes).map((chunk) => Buffer.concat([Buffer.of(1), chunk])),
      Buffer.of(3, vmRun.exitCode),
    ]),
    { headers: { "content-type": "application/octet-stream" } },
  );

const ndjsonLine = (event: object) => Buffer.from(`${JSON.stringify(event)}\n`);

const sprites =
  ({ chunkBytes }: FakeOptions): FakeProvider =>
  (fakeRequest) => {
    if (fakeRequest.method !== "POST" || !fakeRequest.url.pathname.endsWith("/exec"))
      return { response: notFound(fakeRequest) };
    const argv = fakeRequest.url.searchParams.getAll("cmd");
    // A poll waits in the sprite for the command to end; the fake lets it end first.
    if (argv[3] === "sbx-poll") waitForFile(`${argv[4] ?? ""}/exit`);
    if (fakeRequest.url.searchParams.get("stdin") !== "true")
      return { response: spritesAnswer(runArgv(argv), chunkBytes) };
    return {
      response: spritesAnswer(runArgv(argv, fakeRequest.body), chunkBytes),
      bodyBesideScript: "",
    };
  };

const waitForFile = (path: string) => {
  for (let attempt = 0; attempt < 500 && !Fs.existsSync(path); attempt += 1) pause(10);
};

export type FakeOptions = {
  /** How many bytes of output a streaming API sends at a time. */
  readonly chunkBytes: number;
};

export const FAKE_PROVIDERS: Readonly<Record<string, (fakeOptions: FakeOptions) => FakeProvider>> =
  { boat, daytona, instabox, e2b, superserve, sailboxes, beam, sprites };
