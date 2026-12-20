// Compare *complete files* using both real compiler CLIs. Transpile only,
// because these snapshots deliberately omit the upstream dependency graphs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, extname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { original, patch, describe, selected } from "./selected.ts";
import { hash } from "../../src/parse.ts";

const cases = selected(process.argv.slice(2));
const tmp = mkdtempSync(join(tmpdir(), "ts-prove-emit-"));
try {
  for (const dir of ["before", "after"]) mkdirSync(join(tmp, "src", dir), { recursive: true });
  const files: { id: string; output: string }[] = [];
  for (const [i, c] of cases.entries()) {
    const old = await original(c);
    const edited = patch(c, old);
    const input = i + extname(c.path);
    const output = i + (input.endsWith("x") ? ".jsx" : input.endsWith(".mjs") ? ".mjs" : ".js");
    writeFileSync(join(tmp, "src/before", input), old);
    writeFileSync(join(tmp, "src/after", input), edited.text);
    files.push({ id: describe(c), output });
  }
  const previous = new Map<string, string>();
  for (const pkg of ["ts-parser", "typescript"]) {
    const bin = resolve(import.meta.dirname, "../../node_modules", pkg, "bin/tsc");
    const out = join(tmp, "emit-" + pkg);
    const options = { cwd: tmp, encoding: "utf8" as const, timeout: 120000, maxBuffer: 4 * 1024 * 1024 };
    const version = spawnSync(process.execPath, [bin, "--version"], options);
    assert.equal(version.status, 0);
    writeFileSync(
      join(tmp, "tsconfig.json"),
      JSON.stringify({
        include: ["src/**/*"],
        compilerOptions: {
          allowJs: true,
          skipLibCheck: true,
          noCheck: true,
          noResolve: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
          types: [],
          removeComments: true,
          rootDir: "src",
          outDir: out,
        },
      }),
    );
    const p = spawnSync(process.execPath, [bin, "-p", "tsconfig.json"], options);
    assert.equal(p.status, 0, p.error?.message ?? (p.stdout + p.stderr).slice(0, 1200));
    const signatures = [];
    for (const f of files) {
      const a = readFileSync(join(out, "before", f.output), "utf8");
      const b = readFileSync(join(out, "after", f.output), "utf8");
      assert.ok(a.length && a === b, "Changed output for " + f.id);
      if (previous.has(f.id) && previous.get(f.id) !== a) {
        console.log("Compiler versions differ on the unedited file for", f.id);
      }
      previous.set(f.id, a);
      signatures.push(hash(a));
    }
    console.log(
      version.stdout.trim(),
      files.length,
      "unchanged outputs with comments removed",
      hash(signatures.join("\n")),
    );
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
