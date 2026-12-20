import ts from "ts-parser";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { loadSource, annotate, type Source } from "../fixtures.ts";
import { hash, parse } from "../../src/parse.ts";
import { dir, pins } from "./fetch.ts";
import { cases, type Case } from "./cases.ts";

const hashes: Record<string, string> = JSON.parse(
  readFileSync(join(import.meta.dirname, "files.json"), "utf8"),
);
export function metadata(c: Case): Source {
  const pin = pins.find((p) => p.id === c.project)!;
  const digest = hashes[c.project + "/" + c.path];
  assert.match(digest, /^[a-f0-9]{64}$/);
  return { repo: pin.repo, path: c.path, sha: pin.ref, hash: digest };
}
export async function original(c: Case) {
  const pin = pins.find((p) => p.id === c.project)!;
  const meta = metadata(c);
  const file = join(dir(pin), c.path);
  const text = existsSync(file) ? readFileSync(file, "utf8") : await loadSource(meta);
  assert.equal(hash(text), meta.hash);
  return text;
}
export function patch(c: Case, text: string, control = false) {
  const lines = text.split("\n");
  let end = c.line;
  const name = lines[c.line - 1];
  assert.ok(name.includes(c.arrow ?? c.name), c.name + " not at expected line");
  let needle = name;
  while (text.split(needle).length !== 2) {
    assert.ok(end < lines.length && end < c.line + 10, "Anchor not unique for " + c.name);
    needle += "\n" + lines[end++];
  }
  const conditions = [...(c.assumptions ?? []), c.requires, ...(control ? [c.control[0]] : [])].filter(
    Boolean,
  );
  const clauses = [
    ...conditions.map((x) => "@requires " + x),
    ...(control ? [c.control[1]] : c.ensures).map((x) => "@ensures " + x),
  ];
  let out;
  if (c.arrow) {
    const at = text.indexOf(needle) + name.indexOf(c.arrow);
    const comment = "/** " + clauses.join(" ") + " */ ";
    out = { text: text.slice(0, at) + comment + text.slice(at), comments: [comment] };
  } else out = annotate(text, [{ needle, clauses }]);
  assert.ok(out.text.includes(out.comments[0]) && out.text.replace(out.comments[0], "") === text);
  return out;
}
export function definition(c: Case, text: string, control = false) {
  const file = c.project + "/" + c.path;
  const out = patch(c, text, control);
  const ds = parse(file, out.text, new Map(), { unroll: c.unroll });
  assert.equal(ds.length, 1);
  const d = ds[0];
  if (c.arrow) assert.ok(d.name.split(".").at(-1)?.startsWith("callback@"));
  else assert.equal(d.name.split(".").at(-1), c.name);
  assert.equal(d.ensures.length, control ? 1 : c.ensures.length);
  return d;
}
export const describe = (c: Case) => c.project + "/" + (c.key ?? c.name);
export function selected(args: string[]) {
  const ids = args.filter((x) => !x.startsWith("-"));
  const chosen = cases.filter((c) => !ids.length || ids.includes(c.project) || ids.includes(describe(c)));
  assert.ok(chosen.length, "Unknown example");
  assert.ok(
    ids.every((id) => chosen.some((c) => id === c.project || id === describe(c))),
    "Unknown example",
  );
  return chosen;
}
// The runtime replay is restricted to the specific declarations listed in
// cases.ts after verifying the SHA-256 of the complete file.
export function declarations(c: Case, source: string) {
  const sf = ts.createSourceFile(c.path, source, ts.ScriptTarget.Latest, true);
  const parts: string[] = [];
  let target = "",
    params = "";
  function visit(n: ts.Node) {
    if (
      c.arrow &&
      ts.isArrowFunction(n) &&
      n.getText(sf) === c.arrow &&
      sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 === c.line
    ) {
      assert.ok(!target);
      target = "inlineCallback";
      params = n.parameters.map((p) => p.getText(sf)).join(",");
      parts.push("const " + target + " = " + n.getText(sf) + ";");
    }
    if (
      ts.isFunctionDeclaration(n) ||
      ts.isMethodDeclaration(n) ||
      ts.isGetAccessor(n) ||
      ts.isVariableStatement(n)
    ) {
      const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
      const name = ts.isVariableStatement(n)
        ? n.declarationList.declarations[0].name.getText(sf)
        : n.name?.getText(sf);
      if (name && c.helpers?.includes(name)) parts.push(n.getText(sf));
      if (line === c.line && name === c.name) {
        assert.ok(!target);
        const fn = ts.isVariableStatement(n) ? n.declarationList.declarations[0].initializer : n;
        assert.ok(fn && ts.isFunctionLike(fn));
        params = fn.parameters.map((p) => p.getText(sf)).join(",");
        if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n)) {
          const isStatic = n.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
          parts.push("class Probe {" + n.getText(sf) + "}");
          target = ts.isGetAccessor(n)
            ? "Object.getOwnPropertyDescriptor(Probe.prototype," + JSON.stringify(name) + ").get"
            : (isStatic ? "Probe." : "Probe.prototype.") + name;
        } else {
          parts.push(n.getText(sf));
          target = name;
        }
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
  assert.ok(target, "No replay declaration for " + describe(c));
  assert.equal(parts.length, 1 + (c.helpers?.length ?? 0));
  return { target, params, source: parts.join("\n") };
}
