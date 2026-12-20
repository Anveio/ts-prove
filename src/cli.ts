#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "./parse.ts";
import { check, verifyNative, report, Refuted, writeBundle } from "./check.ts";
import { requireThat } from "./ir.ts";

const help = `Usage
  ts-prove check <files...> [--expect N] [--expect-claims N] [--json] [--out DIR]
  ts-prove emit <files...> --out DIR
  --legacy-bool      Interpret bool as the old TS 0.8 boolean primitive.
  --include FILE     Resolve a numeric constant from a local module. Repeat as needed.
  --require-rattle   Fail if any contract lacks a Rattle translation.
  --native           Also run Rattle's closed-program proof build on Linux x86-64.
  --out DIR          Save SMT-LIB, available AnTT and Rattle sources, and a manifest.
                     The directory must be new or empty. Emit alone runs no checker.`;
function main() {
  const {
    values: v,
    positionals: [command, ...files],
  } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: {
      include: { type: "string", multiple: true },
      out: { type: "string" },
      json: { type: "boolean" },
      expect: { type: "string" },
      "expect-claims": { type: "string" },
      "require-rattle": { type: "boolean" },
      native: { type: "boolean" },
      "legacy-bool": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(help);
    return;
  }
  requireThat((command === "check" || command === "emit") && files.length, help);
  const emitOnly = command === "emit";
  requireThat(!emitOnly || (v.out && !v.native), "emit requires --out and cannot run --native");
  requireThat(new Set(files.map((f) => resolve(f))).size === files.length, "Duplicate input path");
  const includes = new Map((v.include ?? []).map((f) => [resolve(f), readFileSync(f, "utf8")]));
  const ds = files.flatMap((f) =>
    parse(f, readFileSync(f, "utf8"), includes, { legacyBool: v["legacy-bool"] }),
  );
  const claims = ds.reduce((n, d) => n + d.ensures.length, 0);
  for (const [key, value] of [
    ["expect", ds.length],
    ["expect-claims", claims],
  ] as const) {
    if (v[key] !== undefined)
      requireThat(String(value) === v[key], "--" + key + " " + v[key] + " mismatched actual count " + value);
  }
  const results = ds.map((d, i) => check(d, i, { emitOnly, requireRattle: v.native || v["require-rattle"] }));
  if (v.native) verifyNative(results);
  if (v.out) writeBundle(v.out, results, !!v.native);
  const info = report(results, !!v.native);
  if (v.json) console.log(JSON.stringify(info, null, 2));
  else {
    for (const f of info.functions) {
      console.log(
        f.status +
          "  " +
          f.file +
          ":" +
          f.line +
          "  " +
          f.name +
          "  " +
          f.claims +
          " postcondition(s)  " +
          f.elapsedMs +
          " ms",
      );
    }
    console.log(
      (emitOnly ? "Generated" : "Checked") +
        " " +
        ds.length +
        " function(s) and " +
        claims +
        " postcondition(s)." +
        (emitOnly ? " No proof checker ran." : ""),
    );
  }
}
try {
  main();
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  if (process.argv.includes("--json"))
    console.log(JSON.stringify({ error: message, ...(e instanceof Refuted ? { model: e.model } : {}) }));
  else console.error(message);
  process.exitCode = 1;
}
