#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { scanPaths } from "./scan.ts";
import { signatures } from "./signatures.ts";
import { parse } from "./parse.ts";
import { check, verifyNative, report, Refuted, writeBundle } from "./check.ts";
import { requireThat } from "./ir.ts";

const help = `Usage
  ts-prove guards <paths...> [--json]         Check both branches of explicit type guards.
  ts-prove signatures <paths...> [--json]     Include explicit return annotations.
  ts-prove scan <paths...> [--details] [--json]   Inventory only. No proof checker runs.
  ts-prove check <files...> [--expect N] [--expect-claims N] [--json] [--out DIR]
  ts-prove emit <files...> --out DIR
  --unroll N         Maximum iterations per loop, 0-32 (default 8). Prove this bound.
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
      details: { type: "boolean" },
      unroll: { type: "string" },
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
  const unroll = Number(v.unroll ?? 8);
  requireThat(
    v.unroll === undefined ||
      (v.unroll === String(unroll) && Number.isInteger(unroll) && unroll >= 0 && unroll <= 32),
    "--unroll needs an integer 0 through 32",
  );
  if (command === "guards" || command === "signatures") {
    requireThat(files.length && Object.keys(v).every((k) => ["json", "unroll", "expect"].includes(k)), help);
    const info = signatures(files, { unroll, predicatesOnly: command === "guards" });
    if (v.expect !== undefined)
      requireThat(
        v.expect === String(info.signatures),
        "Expected " + v.expect + " signatures, found " + info.signatures,
      );
    if (v.json) console.log(JSON.stringify(info, null, 2));
    else {
      for (const item of info.records) {
        console.log(
          item.file + ":" + item.line + ":" + item.column,
          item.name,
          item.status,
          item.reason ?? "",
        );
        for (const test of item.checks ?? [])
          if (test.model) console.log(" ", test.label, "counterexample", JSON.stringify(test.model));
      }
      for (const e of info.failures) console.error(e.file, e.error);
      console.log(
        info.signatures,
        "signatures,",
        info.verified,
        "verified,",
        info.refuted,
        "refuted,",
        info.unsupported,
        "unsupported,",
        info.empty,
        "empty,",
        info.inconclusive,
        "inconclusive,",
        info.failures.length,
        "parse failures",
      );
    }
    if (!info.signatures || info.failures.length || info.signatures !== info.verified) process.exitCode = 1;
    return;
  }
  if (command === "scan") {
    requireThat(
      files.length && Object.keys(v).every((k) => ["details", "json", "legacy-bool", "unroll"].includes(k)),
      help,
    );
    const info = scanPaths(files, { legacyBool: v["legacy-bool"], unroll }, v.details);
    if (v.json) console.log(JSON.stringify(info, null, 2));
    else {
      console.log(
        info.files +
          " files, " +
          info.parseFailures +
          " parse failures, " +
          info.candidates +
          " of " +
          info.bodies +
          " bodies translated. Inventory only. No proofs were run.",
      );
      for (const [k, n] of Object.entries(info.blockers).sort((a, b) => b[1] - a[1])) console.log(n, k);
      for (const row of info.functions ?? [])
        console.log(row.file + ":" + row.line, row.name, row.reason || "candidate");
      for (const { file, error } of info.failures) console.error(file, error);
    }
    if (info.parseFailures) process.exitCode = 1;
    return;
  }
  requireThat(!v.details, "--details is only valid with scan");
  requireThat((command === "check" || command === "emit") && files.length, help);
  const emitOnly = command === "emit";
  requireThat(!emitOnly || (v.out && !v.native), "emit requires --out and cannot run --native");
  requireThat(new Set(files.map((f) => resolve(f))).size === files.length, "Duplicate input path");
  const includes = new Map((v.include ?? []).map((f) => [resolve(f), readFileSync(f, "utf8")]));
  const ds = files.flatMap((f) =>
    parse(f, readFileSync(f, "utf8"), includes, { legacyBool: v["legacy-bool"], unroll }),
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
