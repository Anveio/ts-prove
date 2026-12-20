// Strict, multi-file compilations on the pinned production roots. Unlike
// isolated emit, these load the programs' real imports, check the types and
// compare declarations as well as JS. No package scripts or upstream configs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse, hash } from "../../src/parse.ts";
import { git, dir } from "./fetch.ts";
import { cases } from "./cases.ts";
import { files, selectedPins, ids, cache, snapshot, type Site } from "./indexed.ts";

const projects = [
  "typescript",
  "hono",
  "date",
  "ky",
  "query",
  "immer",
  "redux",
  "pattern",
  "toolkit",
  "is",
  "pqueue",
  "radashi",
  "reselect",
];
const list = selectedPins.filter((p) => projects.includes(p.id));
assert.equal(list.length, ids.length || projects.length, "No strict build profile for one or more projects");
const root = resolve(import.meta.dirname, "../..");
const compilers = ["ts-parser", "typescript"].map((name) => {
  const bin = join(root, "node_modules", name, "bin/tsc");
  const version = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
  assert.equal(version.status, 0);
  return { version: version.stdout.trim().replace(/^Version /, ""), bin };
});
const totals = {
  projects: 0,
  implementationFiles: 0,
  ambientFiles: 0,
  markers: 0,
  contracts: 0,
  cleanPairs: 0,
  diagnosticPairs: 0,
  identicalJavaScript: 0,
  identicalDeclarations: 0,
  changed: 0,
};
const results = [];
const local: {
  id: string;
  version: string;
  jsDigest: string;
  declarationDigest: string;
  manifest: Record<string, string>;
}[] = [];
type Edit = { at: number; text: string };
// Single-line insertion preserves ASI, TS directive locations and source lines.
// Real cases take precedence over an inert marker at the same declaration.
function editsFor(project: string, file: string, text: string, sites: Site[]) {
  const actual = cases.filter((c) => c.project === project && c.path === file);
  const used = new Set<Site>();
  const edits: Edit[] = [];
  for (const c of actual) {
    const matches = sites.filter(
      (s) => s.row.line === c.line && (c.arrow ? s.node.getText() === c.arrow : s.row.name === c.name),
    );
    assert.ok(matches.length <= 1 && (!c.arrow || matches.length === 1), c.name);
    const at = matches.length
      ? matches[0].at
      : text
          .split("\n")
          .slice(0, c.line - 1)
          .join("\n").length + Number(c.line > 1);
    if (matches.length) used.add(matches[0]);
    assert.ok(text.split("\n")[c.line - 1].includes(c.arrow ?? c.name));
    const clauses = [
      ...[...(c.assumptions ?? []), c.requires].filter(Boolean).map((x) => "@requires " + x),
      ...c.ensures.map((x) => "@ensures " + x),
    ];
    edits.push({ at, text: "/** " + clauses.join(" ") + " */ " });
  }
  for (const site of sites) if (!used.has(site)) edits.push({ at: site.at, text: "/** @ensures true */ " });
  edits.sort((a, b) => b.at - a.at);
  let after = text;
  for (const e of edits) after = after.slice(0, e.at) + e.text + after.slice(e.at);
  if (edits.length) {
    const defs = parse(file, after);
    assert.equal(defs.length, edits.length, file);
    for (const c of actual)
      assert.ok(
        defs.some(
          (d) =>
            (c.arrow
              ? d.name.split(".").at(-1)?.startsWith("callback@")
              : d.name.split(".").at(-1) === c.name) &&
            d.ensures.map((e) => e.label).join("\n") === c.ensures.join("\n"),
        ),
        c.name,
      );
    let undo = after;
    for (const e of [...edits].reverse()) {
      assert.equal(undo.slice(e.at, e.at + e.text.length), e.text);
      undo = undo.slice(0, e.at) + undo.slice(e.at + e.text.length);
    }
    assert.equal(undo, text);
  }
  return { after, count: edits.length, contracts: actual.length };
}
function outputs(out: string) {
  const javascript = createHash("sha256"),
    definitions = createHash("sha256");
  const manifest: Record<string, string> = {};
  let js = 0,
    declarations = 0;
  for (const name of (readdirSync(out, { recursive: true }) as string[]).sort()) {
    if (/\.d\.[cm]?ts$/.test(name)) declarations++;
    else if (/\.[cm]?jsx?$/.test(name)) js++;
    else continue;
    const data = readFileSync(join(out, name));
    manifest[name] = createHash("sha256").update(data).digest("hex");
    const digest = name.match(/\.d\.[cm]?ts$/i) ? definitions : javascript;
    digest.update(name + "\0" + data.length + "\0").update(data);
  }
  return {
    js,
    declarations,
    jsDigest: javascript.digest("hex"),
    declarationDigest: definitions.digest("hex"),
    manifest,
  };
}
for (const p of list) {
  // Use a fresh folder under .cache. TypeScript finds only the checked-in
  // toolchain's locked devDependencies. The checked out files are read-only.
  const cwd = mkdtempSync(join(cache, "build-"));
  try {
    const sources: string[] = [];
    let markers = 0,
      contracts = 0;
    const changed = new Map<string, string>();
    const put = (file: string, text: string) => {
      assert.ok(!relative(cwd, resolve(cwd, file)).startsWith(".."));
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    };
    for (const { file, text, sites } of files(p, true)) {
      if (!/\.[mc]?tsx?$/i.test(file)) continue;
      sources.push(file);
      put(file, text);
      const row = editsFor(p.id, file, text, sites);
      if (row.count) changed.set(file, row.after);
      contracts += row.contracts;
      markers += row.count;
    }
    const implementationFiles = sources.length;
    const ambient = [];
    for (const line of git(p, ["ls-tree", "-rz", p.ref, "--", ...p.roots])
      .split("\0")
      .filter(Boolean)) {
      const [info, file] = line.split("\t");
      if (!/\.d\.[mc]?ts$/i.test(file) || !info.startsWith("100")) continue;
      const data = readFileSync(join(dir(p), file));
      const oid = createHash("sha1")
        .update("blob " + data.length + "\0")
        .update(data)
        .digest("hex");
      assert.equal(oid, info.split(" ")[2]);
      ambient.push({ file, oid });
      sources.push(file);
      put(file, data.toString());
    }
    assert.ok(implementationFiles > 0 && markers > 0);
    assert.equal(cases.filter((c) => c.project === p.id).length, contracts);
    const compilerOptions = {
      strict: true,
      types: p.id === "date" ? [] : ["node"],
      skipLibCheck: false,
      lib: p.id === "date" ? ["ESNext"] : ["ESNext", "DOM", "DOM.Iterable"],
      target: "ES2024",
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "preserve",
      removeComments: true,
      allowImportingTsExtensions: true,
      rewriteRelativeImportExtensions: true,
      noEmitOnError: true,
      declaration: true,
      outDir: "out",
      rootDir: ".",
      ...(p.id === "radashi" ? { paths: { radashi: ["./src/mod.ts"] } } : {}),
    };
    put("tsconfig.json", JSON.stringify({ compilerOptions, files: sources }));
    const out = join(cwd, "out");
    function run(bin: string) {
      rmSync(out, { recursive: true, force: true });
      const r = spawnSync(process.execPath, [bin, "-p", ".", "--pretty", "false"], {
        cwd,
        encoding: "utf8",
        timeout: 240000,
        maxBuffer: 32 * 1024 ** 2,
      });
      if (r.error) throw r.error;
      assert.equal(r.stderr, "");
      const diagnostics = r.stdout.trim();
      const codes = [...diagnostics.matchAll(/error TS(\d+):/g)].map((x) => Number(x[1]));
      if (r.status !== 0) {
        assert.ok(codes.length > 0 && r.status !== null);
        return { diagnostics, codes };
      }
      assert.equal(diagnostics, "");
      const emitted = outputs(out);
      assert.equal(emitted.js, implementationFiles);
      assert.equal(emitted.declarations, implementationFiles);
      return { diagnostics, codes, emitted };
    }
    const before = compilers.map((c) => run(c.bin));
    for (const [file, after] of changed) put(file, after);
    const pairs = compilers.map(({ bin, version }, index) => {
      const actual = run(bin);
      assert.deepEqual(actual, before[index], p.id + " " + version + " diagnostics or emit changed");
      if (actual.emitted) {
        totals.cleanPairs++;
        totals.identicalJavaScript += actual.emitted.js;
        totals.identicalDeclarations += actual.emitted.declarations;
      } else totals.diagnosticPairs++;
      console.log(
        p.id,
        version,
        actual.emitted
          ? actual.emitted.js + " JS + d.ts pairs equal"
          : actual.codes.length + " original diagnostics unchanged",
      );
      if (actual.emitted) {
        const { js, declarations, jsDigest, declarationDigest, manifest } = actual.emitted;
        console.log("EMIT", p.id, version, jsDigest, declarationDigest);
        local.push({ id: p.id, version, jsDigest, declarationDigest, manifest });
        return { version, js, declarations, jsDigest, declarationDigest };
      }
      return { version, codes: [...actual.codes].sort((a, b) => a - b) };
    });
    results.push({
      id: p.id,
      ref: p.ref,
      implementationFiles,
      ambient,
      markers,
      contracts,
      config: hash(JSON.stringify(compilerOptions)),
      pairs,
    });
    totals.projects++;
    totals.implementationFiles += implementationFiles;
    totals.ambientFiles += ambient.length;
    totals.markers += markers;
    totals.contracts += contracts;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
assert.equal(totals.cleanPairs + totals.diagnosticPairs, totals.projects * 2);
console.log(totals);
// Compare exact files before and after on this host. Cross-platform checks
// also retain the JS and declaration digests. Normalize diagnostic order
// between hosts and keep individual hashes for local review.
writeFileSync(
  join(cache, "builds-emit.json"),
  JSON.stringify({ platform: process.platform, arch: process.arch, local }, null, 2) + "\n",
);
snapshot("builds.json", { totals, results });
