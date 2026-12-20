// Rebuild native sources directly from the same pinned, annotated input files.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fixtures, prepare } from "./fixtures.ts";
import { parse } from "../src/parse.ts";
import { lower, program } from "../src/natural.ts";
import { hash } from "../src/parse.ts";
import assert from "node:assert/strict";
const defs = parse("examples/legacy.ts", readFileSync("examples/legacy.ts", "utf8"));
for (const f of fixtures.filter((f) => f.native)) {
  const p = await prepare(f);
  defs.push(...parse(p.file, p.text, p.includes));
}
defs.push(...parse("src/witness.ts", readFileSync("src/witness.ts", "utf8")));
assert.equal(defs.length, 7);
const native = defs.map((d, i) => lower(d, i));
const code = program(native);
const file = resolve("bench/generated.rt");
if (process.argv.includes("--record")) writeFileSync(file, code);
assert.equal(readFileSync(file, "utf8"), code, "Regenerate the checked-in native artifact");
for (const [i, d] of defs.entries()) console.log("verified" + i, d.name, d.sha256);
console.log(hash(code) + "  bench/generated.rt");
