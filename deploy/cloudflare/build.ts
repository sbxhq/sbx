import { build } from "esbuild";
import * as FileSystem from "node:fs";
import * as Path from "node:path";
import * as Zlib from "node:zlib";

const directory = import.meta.dirname;
const outfile = Path.join(directory, "dist/worker.mjs");

const bundle = await build({
  entryPoints: [Path.join(directory, "ingress/worker.ts")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "es2024",
  conditions: ["workerd", "worker"],
  external: ["cloudflare:*"],
  loader: { ".sh": "text" },
  metafile: true,
  logLevel: "warning",
  // A CommonJS dependency's `require` of a Node builtin, which `nodejs_compat` answers.
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire("/");',
  },
});

const effectCopies = new Set(
  Object.keys(bundle.metafile.inputs)
    .filter((input) => input.includes("/effect/dist/"))
    .map((input) => input.split("/effect/dist/")[0]),
);
if (effectCopies.size !== 1) {
  throw new Error(
    `The Worker bundles ${effectCopies.size} copies of effect; it needs exactly one.`,
  );
}

const gzipped = Zlib.gzipSync(FileSystem.readFileSync(outfile)).length;
console.log(
  `Built ${Path.relative(process.cwd(), outfile)} (${Math.round(gzipped / 1024)} KiB gzipped)`,
);
