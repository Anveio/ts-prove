// Each application compiler runs in a disposable folder outside the tool's project.
// No package from the historical matrix is installed in the caller's application.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { prepare, oldMath } from "./fixtures.ts";
process.chdir(resolve(import.meta.dirname, ".."));
const versions: string[] = JSON.parse(readFileSync("bench/versions.json", "utf8"));
const root = resolve(process.env.TS_MATRIX || ".tools/versions");
const template = readFileSync("examples/legacy.ts", "utf8");
const raw = template.slice(template.indexOf("export function"));
const historical = await prepare(oldMath);
const boolSource = readFileSync("examples/ts08/invert.ts", "utf8");
const boolBaseline = boolSource.slice(boolSource.indexOf("export function"));
const boolRows = ["version,emitted_bytes,sha256,behavior_checks"];
const early = (v: string) => /^0\.(?:8\.\d+|9\.0)$/.test(v);
const boolOnly = process.argv.includes("--bool-only");
const results = [
  "version,emitted_bytes,sha256,behavior_checks,2014_baseline,2014_annotated,2014_sha256,2014_behavior_checks",
];
const failed: string[] = [];
function run(binary: string, argv: string[], cwd: string) {
  const r = spawnSync(binary, argv, { cwd, encoding: "utf8", timeout: 120000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error((r.stdout + r.stderr).trim().slice(0, 400));
  return r.stdout;
}
for (const version of boolOnly ? versions.filter(early) : versions) {
  const dir = join(root, version);
  const tmp = mkdtempSync(join(tmpdir(), "ts-prove-legacy-"));
  try {
    mkdirSync(dir, { recursive: true });
    const pkg = join(dir, "node_modules/typescript");
    if (!existsSync(join(pkg, "package.json"))) {
      run(
        "npm",
        [
          "install",
          "--prefix",
          dir,
          "--no-audit",
          "--no-fund",
          "--ignore-scripts",
          "--no-save",
          "typescript@" + version,
        ],
        dir,
      );
    }
    const meta = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
    assert.equal(meta.version, version);
    const bin = join(pkg, meta.bin.tsc);
    const source = join(tmp, "input.ts"),
      output = join(tmp, "input.js");
    // TS 0.8.x and 0.9.0 strip comments by default and lack --removeComments.
    const removeComments = !early(version);
    const flags = ["--module", "commonjs", ...(removeComments ? ["--removeComments"] : []), "input.ts"];
    function compile(code: string) {
      rmSync(output, { force: true });
      writeFileSync(source, code);
      run("node", [bin, ...flags], tmp);
      return readFileSync(output);
    }
    if (early(version)) {
      const boolJS = compile(boolBaseline);
      assert.ok(boolJS.length > 0);
      assert.equal(compile(boolSource).equals(boolJS), true, "TS 0.8 bool output differs");
      writeFileSync(
        join(tmp, "run.cjs"),
        `const {invert}=require("./input.js");
if(invert(true)!==false || invert(false)!==true)throw Error("bool mismatch");`,
      );
      run("node", ["run.cjs"], tmp);
      boolRows.push([version, boolJS.length, createHash("sha256").update(boolJS).digest("hex"), 2].join(","));
      console.log("PASS bool", version);
      if (boolOnly) continue;
    }
    const old = compile(raw),
      annotated = compile(template);
    assert.ok(old.length > 0);
    assert.equal(annotated.equals(old), true, "emitted output differs");
    writeFileSync(
      join(tmp, "run.cjs"),
      `const {frameCount}=require("./input.js");
for(const [a,b] of [[0,1],[2,32],[0,4294967295],[4294967294,4294967295]]) {
  if(frameCount(a,b)!==b-a)throw Error("Runtime mismatch");
}`,
    );
    run("node", ["run.cjs"], tmp);
    const digest = createHash("sha256").update(old).digest("hex");
    // The 2014 file references the rest of the compiler for types. Its
    // two methods need no definitions, so resolve the reference to an empty stub.
    writeFileSync(join(tmp, "references.ts"), "");
    const baselineIncompatible = Number(version.split(".")[0]) >= 6;
    if (baselineIncompatible) {
      for (const code of [historical.original, historical.text]) {
        assert.throws(() => compile(code), /TS1540/);
      }
      results.push([version, old.length, digest, 4, "TS1540", "TS1540", "", 0].join(","));
    } else {
      const historicalJs = compile(historical.original);
      assert.ok(historicalJs.length > 0);
      assert.equal(compile(historical.text).equals(historicalJs), true, "historical output differs");
      writeFileSync(
        join(tmp, "run.cjs"),
        `const ctx={};
require("node:vm").runInNewContext(require("node:fs").readFileSync("input.js","utf8"),ctx);
const helper=ctx.TypeScript.MathPrototype;
for(const [a,b] of [[0,0],[1,2],[4,2],[4294967295,0]]){
  if(helper.max(a,b)!==Math.max(a,b)||helper.min(a,b)!==Math.min(a,b))throw Error("2014 mismatch");
}`,
      );
      run("node", ["run.cjs"], tmp);
      results.push(
        [
          version,
          old.length,
          digest,
          4,
          "ok",
          "ok",
          createHash("sha256").update(historicalJs).digest("hex"),
          8,
        ].join(","),
      );
    }
    console.log(
      "PASS",
      version,
      old.length,
      "identical JS bytes",
      baselineIncompatible ? "historical baseline TS1540" : "2014 identical",
    );
  } catch (e) {
    failed.push(version);
    console.error("FAIL", version, (e as Error).message);
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}
assert.deepEqual(failed, [], "One or more application compilers failed");
if (process.argv.includes("--record")) {
  if (!boolOnly) writeFileSync("bench/compat.csv", results.join("\n") + "\n");
  writeFileSync("bench/legacy-bool.csv", boolRows.join("\n") + "\n");
}
