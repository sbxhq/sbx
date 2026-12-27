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

// The preview domain's own page and security.txt (RFC 9116), served on its apex. Every build
// moves `Expires` a year ahead, so the file goes stale only if nobody deploys for a year.
const previewDomain = Path.join(directory, "dist/preview-domain");
FileSystem.rmSync(previewDomain, { recursive: true, force: true });
FileSystem.cpSync(Path.join(directory, "preview-domain"), previewDomain, { recursive: true });
const expires = new Date();
expires.setUTCFullYear(expires.getUTCFullYear() + 1);
expires.setUTCHours(0, 0, 0, 0);
FileSystem.mkdirSync(Path.join(previewDomain, ".well-known"));
FileSystem.writeFileSync(
  Path.join(previewDomain, ".well-known/security.txt"),
  `Contact: mailto:batuhan.ckr@outlook.de
Expires: ${expires.toISOString()}
Preferred-Languages: en, de
`,
);
