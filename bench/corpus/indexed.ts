// Read-only iteration over the exact bodies selected by corpus:scan.
import ts from "ts-parser";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { type Target, hash, targetOf } from "../../src/parse.ts";
import { type BodyRow } from "../../src/scan.ts";
import { type Pin, root, dir, pins } from "./fetch.ts";

export const cache = resolve(root, "../analysis");
export const ids = process.argv.slice(2).filter((x) => !x.startsWith("-"));
export const selectedPins = pins.filter((p) => !ids.length || ids.includes(p.id));
assert.equal(selectedPins.length, ids.length || pins.length, "Unknown or repeated project");
const inventory = JSON.parse(readFileSync(join(cache, "current.json"), "utf8"));
export const expected = inventory.totals as { candidates: number };
export type Site = {
  row: BodyRow;
  node: ts.FunctionLikeDeclaration;
  target: Target;
  at: number;
  where: string;
};
export function* files(p: Pin, allFiles = false) {
  const snapshot = inventory.results.find((r: { id: string }) => r.id === p.id);
  assert.equal(snapshot.ref, p.ref);
  const list = readFileSync(join(cache, p.id + "-current.jsonl"), "utf8");
  assert.equal(hash(list), snapshot.inventory);
  let count = 0;
  for (const line of list.trim().split("\n")) {
    const { file, oid, rows } = JSON.parse(line) as { file: string; oid: string; rows: BodyRow[] };
    const wanted = new Map(rows.filter((r) => !r.reason).map((r) => [r.line + ":" + r.column, r]));
    if (!wanted.size && !allFiles) continue;
    const raw = readFileSync(join(dir(p), file));
    assert.equal(
      createHash("sha1")
        .update("blob " + raw.length + "\0")
        .update(raw)
        .digest("hex"),
      oid,
    );
    const text = raw.toString();
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const sites: Site[] = [];
    function visit(n: ts.Node) {
      if (ts.isFunctionLike(n) && "body" in n && n.body) {
        const c = sf.getLineAndCharacterOfPosition(n.getStart(sf));
        const key = c.line + 1 + ":" + (c.character + 1);
        const row = wanted.get(key);
        if (row) {
          wanted.delete(key);
          const target = targetOf(n);
          assert.ok(target);
          const doc = (target as ts.Node & { jsDoc?: ts.JSDoc[] }).jsDoc?.[0];
          sites.push({
            row,
            node: n,
            target,
            at: doc?.getStart(sf) ?? target.getStart(sf),
            where: p.id + "/" + file + ":" + key + " " + row.name,
          });
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
    assert.equal(wanted.size, 0);
    count += sites.length;
    yield { file, oid, text, sf, sites };
  }
  assert.equal(count, snapshot.candidates);
}
export function mark(text: string, sites: Site[], clause: (s: Site, i: number) => string) {
  const edits = sites.map((site, i) => ({ at: site.at, comment: "/** " + clause(site, i) + " */ " }));
  for (const { at, comment } of edits.sort((a, b) => b.at - a.at))
    text = text.slice(0, at) + comment + text.slice(at);
  return text;
}
export function snapshot(file: string, data: unknown) {
  const report = JSON.stringify(data, null, 2) + "\n";
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, file), report);
  if (!ids.length) {
    const path = join(import.meta.dirname, file);
    if (process.argv.includes("--record")) writeFileSync(path, report);
    assert.equal(
      hash(report),
      hash(readFileSync(path, "utf8")),
      file + " changed. Review .cache/analysis first.",
    );
  }
}
