// These three unedited functions are pinned separately from the synthetic
// callers below. This is a signature check, not a claim of app-level reachability.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { original, selected, metadata } from "./selected.ts";
import { loadSource } from "../fixtures.ts";
import ts from "ts-parser";
import { hash, source as parseFile } from "../../src/parse.ts";
import { checkSignature } from "../../src/signatures.ts";
import { pins } from "./fetch.ts";
const pinned = pins.find((p) => p.id === "vscode")!;
const code = [];
for (const [name, path, digest, declHash] of [
  [
    "optionalString",
    "src/vs/platform/agentHost/node/agentHostSessionStateDatabase.ts",
    "24d8820420fab5a79f207f6b2bfa26da7e6f98ea304237df2f0a6724e5d343a8",
    "7a48f4778993764a677b5fb6334548b69d161a34b39df58ddfc7dd5f23b3ad01",
  ],
  [
    "valueValidatesAsType",
    "src/vs/workbench/services/preferences/common/preferencesValidation.ts",
    "98983ab6887da0485da1b4df630bda85844557ebaca7757ca91259602b63336d",
    "04eb4e23b95c33d29a5dfd15d0d868aac607d2dbdeaf51e2262c400a289d040a",
  ],
]) {
  const text = await loadSource({ repo: pinned.repo, sha: pinned.ref, path, hash: digest });
  const sf = parseFile(path, text);
  const s = sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(s && ts.isFunctionDeclaration(s) && hash(s.getText()) === declHash);
  const result = checkSignature(sf, s);
  assert.equal(result.status, "refuted");
  assert.equal(result.checks?.at(-1)?.label, "result");
  console.log(pinned.repo, pinned.ref, path + "#L" + result.line, "refuted", result.annotation);
  code.push(s.getText());
}
const c = selected(["ky"]).find((c) => c.path === "source/utils/is.ts")!;
const line = (await original(c)).split("\n")[7];
assert.equal(
  line,
  "export const isNonNegativeNumber = (value: unknown): value is number => typeof value === 'number' && value >= 0;",
);
const input = parseFile(c.path, await original(c));
const fn = input.statements.find((s) => ts.isVariableStatement(s) && s.getText() === line);
assert.ok(fn && ts.isVariableStatement(fn));
const init = fn.declarationList.declarations[0].initializer;
assert.ok(init && ts.isArrowFunction(init));
const guard = checkSignature(input, init);
assert.equal(guard.status, "refuted");
assert.equal(guard.checks?.at(-1)?.label, "whenFalse");
assert.equal(guard.checks?.at(-2)?.verdict, "unsat");
const source =
  code.join("\n") +
  "\n" +
  line +
  `
function format(input: number | string): string {
 if (isNonNegativeNumber(input)) return 'valid';
 const narrowed: string = input;
 return narrowed.toUpperCase();
}
function total(input: number | string): string {
 if (typeof input === 'string') return input.toUpperCase();
 return isNonNegativeNumber(input) ? 'valid' : 'negative or NaN';
}
let failure = '';
try { format(-1); } catch(e) { if (e instanceof TypeError) failure = e.name; }
const record = {};
const asString: string | undefined = optionalString(record);
const asBoolean: boolean = valueValidatesAsType(undefined,'object');
const asBooleanZero: boolean = valueValidatesAsType(0,'object');
console.log(JSON.stringify([isNonNegativeNumber(-1),failure,format('ok'),total(-1),total(12),Object.is(asString,record),typeof asBoolean,Object.is(asBooleanZero,0)]));
`;
const tmp = mkdtempSync(join(tmpdir(), "ts-prove-guard-"));
try {
  writeFileSync(join(tmp, "guard.ts"), source);
  writeFileSync(
    join(tmp, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        types: [],
        noEmitOnError: true,
      },
      files: ["guard.ts"],
    }),
  );
  const options = { cwd: tmp, encoding: "utf8" as const, timeout: 30000 };
  console.log(metadata(c).repo, metadata(c).sha, "source/utils/is.ts#L8");
  for (const pkg of ["ts-parser", "typescript"]) {
    const bin = resolve(import.meta.dirname, "../../node_modules", pkg, "bin/tsc");
    const compile = spawnSync(process.execPath, [bin, "-p", ".", "--outDir", pkg], options);
    assert.equal(compile.status, 0, compile.error?.message ?? compile.stdout + compile.stderr);
    const run = spawnSync(process.execPath, [join(tmp, pkg, "guard.js")], options);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), [
      false,
      "TypeError",
      "OK",
      "negative or NaN",
      "valid",
      true,
      "undefined",
      true,
    ]);
    console.log(
      spawnSync(process.execPath, [bin, "--version"], options).stdout.trim(),
      "strict build passed. Ky false branch threw TypeError. VS Code returned the object, undefined and 0.",
    );
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
