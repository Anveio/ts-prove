// Derive public coverage tables from checked-in observations. No downloads
// and no installed solvers required. Cross-check denominators before writing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { pins } from "./fetch.ts";

const here = import.meta.dirname;
const read = <T>(file: string): T => JSON.parse(readFileSync(join(here, file + ".json"), "utf8"));
type Snapshot = {
  id: string;
  ref: string;
  files: number;
  lines: number;
  bodies: number;
  candidates: number;
  parseFailures: number;
  sources: string;
  blockers: Record<string, number>;
  features: Record<string, { seen: number; candidates: number }>;
};
type Headline = { totals: Record<string, number> };
type Inventory = { baseline: string; results: Snapshot[] } & Headline;
type Verdict = {
  total: number;
  blocked: number;
  unsupported: number;
  verified: number;
  refuted: number;
  inconclusive: number;
  empty: number;
  replayed: number;
  abstract: number;
};
type Counts = { bodies: number; noExplicit: number; predicate: Verdict; return: Verdict };
type Project = { id: string };
type Contract = { id: string; source: string; ensures: string[]; requires: string[]; translation?: string };
type Numeric = {
  project: string;
  outcome: string;
  shape: string;
  source: string;
  name: string;
  model?: Record<string, string>;
};
const current = read<Inventory>("current"),
  baseline = read<Inventory>("baseline");
const sig = read<{
  totals: Counts;
  results: (Counts & Project)[];
  issues: {
    project: string;
    kind: string;
    source: string;
    name: string;
    checks: { label: string; model?: Record<string, string> }[];
    abstract?: boolean;
  }[];
}>("signatures");
const proofs = read<{ total: Record<string, number>; records: Contract[] }>("proofs");
const finite = read<Headline & { records: Numeric[] }>("finite");
const differential = read<
  Headline & { results: (Project & { bodies: number; vectors: number; computed: number })[] }
>("differential");
const run = read<
  Headline & {
    results: (Project & {
      bodies: number;
      executedBodies: number;
      vectors: number;
      evaluations: number;
      boundSkipped: number;
    })[];
  }
>("runtime");
const compile = read<Headline>("compile"),
  placement = read<Headline>("placement");
const builds = read<
  Headline & {
    results: (Project & {
      implementationFiles: number;
      markers: number;
      contracts: number;
      pairs: { version: string; js?: number; declarations?: number; codes?: number[] }[];
    })[];
  }
>("builds");
const syntax = read<Headline>("conformance");
const count = (n: number) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const pct = (n: number, d: number) => ((100 * n) / d).toFixed(2) + "%";
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const features = new Map<string, { seen: number; candidates: number }>(),
  blocked = new Map<string, number>();
const totals = current.totals,
  n = totals.candidates,
  den = totals.bodies;
const zero = baseline.totals.candidates,
  d = differential.totals;
function find<T extends Project>(rows: T[], id: string): T {
  const matches = rows.filter((x) => x.id === id);
  assert.equal(matches.length, 1, id);
  return matches[0];
}
const rows = pins.map((p) => {
  const x = find(current.results, p.id),
    before = find(baseline.results, p.id);
  const sign = find(sig.results, p.id),
    diff = find(differential.results, p.id),
    r = find(run.results, p.id);
  const build = builds.results.find((t) => t.id === p.id);
  assert.equal(x.ref, p.ref);
  for (const key of ["sources", "ref", "files", "lines", "bodies"] as const)
    assert.equal(x[key], before[key]);
  assert.equal(x.bodies, sign.bodies);
  assert.equal(x.bodies, x.candidates + sum(Object.values(x.blockers)));
  assert.equal(x.parseFailures, 0);
  assert.equal(x.candidates, diff.bodies);
  assert.equal(x.candidates, r.executedBodies);
  assert.equal(r.bodies, r.executedBodies);
  assert.equal(diff.vectors, r.vectors);
  assert.equal(2 * (r.vectors - r.boundSkipped), r.evaluations);
  for (const [k, v] of Object.entries(x.features)) {
    const a = features.get(k) ?? { seen: 0, candidates: 0 };
    a.seen += v.seen;
    a.candidates += v.candidates;
    features.set(k, a);
  }
  for (const [k, v] of Object.entries(x.blockers)) blocked.set(k, (blocked.get(k) ?? 0) + v);
  const cases = proofs.records.filter((t) => t.id.split("/")[0] === p.id);
  const numbers = finite.records.filter((t) => t.project === p.id);
  const guards = sign.predicate,
    returns = sign.return;
  assert.equal(sign.noExplicit + guards.total + returns.total, x.bodies);
  for (const t of [guards, returns])
    assert.equal(t.total, t.blocked + t.verified + t.refuted + t.unsupported + t.empty + t.inconclusive);
  for (const b of build?.pairs ?? []) if (b.js) assert.equal(b.js, b.declarations);
  return {
    id: p.id,
    name: p.repo + (p.id === "ts2014" ? " (2014)" : ""),
    url: "https://github.com/" + p.repo + "/tree/" + p.ref,
    roots: p.roots,
    files: x.files,
    lines: x.lines,
    bodies: x.bodies,
    before: before.candidates,
    translated: x.candidates,
    computed: diff.computed,
    rate: x.candidates / x.bodies,
    cases: cases.length,
    claims: sum(cases.map((t) => t.ensures.length)),
    native: cases.filter((t) => t.translation).length,
    vectors: r.vectors,
    evaluations: r.evaluations,
    exceeded: r.boundSkipped,
    guards,
    returns,
    noExplicit: sign.noExplicit,
    number: numbers.length,
    finite: numbers.filter((t) => t.outcome === "proved").length,
    build: build?.pairs,
    blockers: Object.entries(x.blockers)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6),
  };
});
const projects = new Set(pins.map((x) => x.repo)).size;
assert.equal(projects, proofs.total.repositories);
for (const [key, value] of Object.entries({
  files: totals.files,
  bodies: den,
  translated: n,
  before: zero,
  computed: d.computed,
  claims: proofs.total.postconditions,
  cases: proofs.total.bodies,
  vectors: d.vectors,
  evaluations: run.totals.evaluations,
  number: finite.totals.bodies,
  finite: finite.totals.proved,
})) {
  assert.equal(sum(rows.map((x) => Number(x[key as keyof typeof x]))), value, key);
}
assert.equal(n, compile.totals.markers);
assert.equal(n, placement.totals.markers);
assert.equal(
  compile.totals.changes + placement.totals.clashes + builds.totals.changed + syntax.totals.emitChanges,
  0,
);
assert.equal(compile.totals.cleanPairs + compile.totals.diagnosticPairs, compile.totals.files * 2);
assert.equal(n, d.computed + d.directArgument + d.aggregate + d.constantBody);
const sorted = [...rows].sort((a, b) => a.rate - b.rate);
const mid = Math.floor(sorted.length / 2);
const median = 100 * (sorted.length % 2 ? sorted[mid].rate : (sorted[mid - 1].rate + sorted[mid].rate) / 2);
const big = [...rows].sort((a, b) => b.bodies - a.bodies)[0];
const problems = [...blocked].sort((a, b) => b[1] - a[1]);
const byFeature = [...features].sort((a, b) => b[1].seen - a[1].seen);
const issues = sig.issues.flatMap((t) =>
  t.checks
    .filter((q) => q.model)
    .map((q) => ({
      project: t.project,
      source: t.source,
      name: t.name,
      kind: t.kind,
      label: q.label,
      abstract: !!t.abstract,
      model: q.model,
    })),
);
const summary = {
  projects,
  snapshots: pins.length,
  ...totals,
  before: zero,
  median,
  constant: d.constantBody,
  direct: d.directArgument,
  aggregate: d.aggregate,
  computed: d.computed,
  ...proofs.total,
  files: totals.files,
  bodies: den,
  proofBodies: proofs.total.bodies,
  proofFiles: proofs.total.files,
  signatures: sig.totals,
  finite: finite.totals,
  runtime: run.totals,
  syntax: syntax.totals,
  compile: compile.totals,
  builds: builds.totals,
};
const output = resolve(here, "../../docs");
const write = (file: string, content: string) => {
  const path = join(output, file);
  if (process.argv.includes("--record")) writeFileSync(path, content);
  assert.equal(
    readFileSync(path, "utf8"),
    content,
    file + " is stale. Review snapshots and regenerate with --record.",
  );
};
const high = issues.filter((t) => t.label === "result" || t.label === "whenFalse" || t.label === "whenTrue");
const maxBreakdown = problems[0][1];
const md = [
  "# Production TypeScript verification coverage",
  "",
  "Across " +
    projects +
    " repositories, the translator accepted **" +
    count(n) +
    " of " +
    count(den) +
    " bodies (" +
    pct(n, den) +
    ")** without extra data assumptions. The same input files gave " +
    count(zero) +
    " candidates at [the initial revision](https://github.com/Anveio/ts-prove/tree/" +
    baseline.baseline +
    "). Translation is a prerequisite for a proof. It says nothing by itself about whether a useful guarantee holds.",
  "",
  "![First translation blockers and composition of accepted bodies](coverage.svg)",
  "",
  "## What passed",
  "",
  "| Check | Result | Scope |",
  "| --- | --- | --- |",
  "| [Source inventory](../bench/corpus/current.json) | " +
    count(totals.files) +
    " files, " +
    count(totals.lines) +
    " lines, zero parse failures | Selected implementation roots with callbacks and nested bodies counted separately. |",
  "| [Property checks](../bench/corpus/proofs.json) | " +
    proofs.total.postconditions +
    " postconditions on " +
    proofs.total.bodies +
    " reviewed bodies, " +
    proofs.total.counterexamplesReplayed +
    " false controls reproduced | Explicit preconditions. Includes " +
    proofs.total.translations +
    " native translations. |",
  "| [Explicit signatures](signatures.md) | " +
    count(sig.totals.predicate.verified) +
    " predicates and " +
    count(sig.totals.return.verified) +
    " ordinary returns proved | " +
    high.length +
    " branch or return-value counterexamples reproduced in both compiler outputs. Throws and loop limits are separate. |",
  "| [Numeric stress test](../bench/corpus/finite.json) | " +
    finite.totals.proved +
    " of " +
    finite.totals.bodies +
    " proved finite on finite numeric inputs | " +
    finite.totals.nonfinite +
    " nonfinite results, " +
    finite.totals.throws +
    " throws, " +
    finite.totals.bound +
    " loop limits, " +
    finite.totals.unknown +
    " unknown. Many APIs impose stronger input requirements. |",
  "| [Differential tests](../bench/corpus/differential.json) | " +
    count(d.vectors) +
    " inputs matched ground SMT evaluation | " +
    count(d.value) +
    " normal returns, " +
    count(d.throw) +
    " throws, " +
    count(d.bound) +
    " past the loop budget. |",
  "| [Engine replay](../bench/corpus/runtime.json) | " +
    count(run.totals.evaluations) +
    " executions matched across two compilers | Extracted bodies in QuickJS. Excludes " +
    d.bound +
    " over-budget inputs per compiler. |",
  "| [File emit](../bench/corpus/compile.json) | " +
    count(compile.totals.files) +
    " files, " +
    count(compile.totals.cleanPairs) +
    " clean pairs, " +
    compile.totals.diagnosticPairs +
    " unchanged diagnostic pair | ES2022 with comments removed. No project type-checking in this step. |",
  "| [Strict builds](../bench/corpus/builds.json) | " +
    builds.totals.cleanPairs +
    " clean pairs, " +
    builds.totals.diagnosticPairs +
    " with unchanged original diagnostics | " +
    count(builds.totals.identicalJavaScript) +
    " JS files and the same number of declarations identical after comment removal. |",
  "| [TypeScript syntax suite](../bench/corpus/conformance.json) | " +
    count(syntax.totals.fixtures) +
    " fixtures, " +
    count(syntax.totals.units) +
    " source units, " +
    syntax.totals.emitChanges +
    " emit changes | Deliberately invalid inputs included. This runs a syntax and placement probe. |",
  "",
  "The experiments overlap. Adding their successful bodies would double-count functions. [The protocol](../bench/corpus/README.md) lists selection rules, model assumptions, dependencies and commands. These results do not certify a whole repository, test deployed call paths, or measure agent time or tokens.",
  "",
  "## Each pinned source tree",
  "",
  big.name +
    " contributes " +
    pct(big.bodies, den) +
    " of bodies. Excluding that tree, " +
    count(n - big.translated) +
    " of " +
    count(den - big.bodies) +
    " translated (" +
    pct(n - big.translated, den - big.bodies) +
    "). The median of " +
    rows.length +
    " snapshot rates is " +
    median.toFixed(2) +
    "%. Each row links to its exact revision. The [root list](../bench/corpus/pins.json) specifies which directories were included.",
  "",
  "The first two candidate columns compare the initial and current translators. **Declarations** counts verified explicit predicate and return annotations. **Cases** counts selected hand-specified bodies. **Claims** counts their postconditions. Additional contracts can unlock bodies absent from the inventory.",
  "",
  "| Project | Files | Bodies | Original | Current | Share | Declarations | Cases | Claims |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ...rows.map(
    (x) =>
      "| [" +
      x.name +
      "](" +
      x.url +
      ") | " +
      [
        count(x.files),
        count(x.bodies),
        count(x.before),
        count(x.translated),
        pct(x.translated, x.bodies),
        count(x.guards.verified + x.returns.verified),
        x.cases,
        x.claims,
      ].join(" | ") +
      " |",
  ),
  "",
  "## Strict multi-file builds",
  "",
  "The compiler sees the same source graph before and after inserting " +
    builds.totals.markers +
    " comments, including " +
    builds.totals.contracts +
    " real proof contracts. These [strict build profiles](../bench/corpus/builds.ts) use pinned compiler versions and real dependencies. They do not invoke upstream packaging, test or deployment scripts. For a clean pair both file names and contents must match. For an unsuccessful build every diagnostic must remain identical. A pre-existing error receives no build credit.",
  "",
  "| Project | TS files | " + builds.results[0].pairs.map((b) => b.version).join(" | ") + " |",
  "| --- | ---: | --- | --- |",
  ...builds.results.map(
    (x) =>
      "| " +
      find(rows, x.id).name +
      " | " +
      count(x.implementationFiles) +
      " | " +
      x.pairs
        .map((t) => (t.codes ? t.codes.length + " original errors" : "Identical JS and declarations"))
        .join(" | ") +
      " |",
  ),
  "",
  "## Where translation stopped",
  "",
  "Only the first reason per rejected body is counted. Removing it can expose another blocker. The [executable language matrix](support.md) tests individual features with positive and negative examples.",
  "",
  "| First reason | Bodies | Share of rejected bodies |",
  "| --- | ---: | ---: |",
  ...problems.map(([k, v]) => "| `" + k + "` | " + count(v) + " | " + pct(v, den - n) + " |"),
  "",
  "## Feature incidence",
  "",
  "Counts overlap. A body can contain several features and a syntactic occurrence may be unreachable. The last column measures how many bodies containing the feature translated. It cannot establish full support for that feature.",
  "",
  "| Syntax category | Bodies containing it | Candidates | Candidate share |",
  "| --- | ---: | ---: | ---: |",
  ...byFeature.map(
    ([k, v]) =>
      "| `" +
      k +
      "` | " +
      count(v.seen) +
      " | " +
      count(v.candidates) +
      " | " +
      pct(v.candidates, v.seen) +
      " |",
  ),
  "",
].join("\n");
write("production-coverage.md", md);
const names: Record<string, string> = {
  "expression/CallExpression": "Calls",
  "expression/property": "Property access",
  nonlocal: "Nonlocal bindings",
  "async-generator-decorator": "Async, generator or decorator",
  "statement/ExpressionStatement": "Expression statements",
  "expression/ThisKeyword": "Receiver access",
  "parameter-shape": "Parameters",
  "declaration/Constructor": "Constructors",
};
const bars = problems.slice(0, 6).map(([k, v], i) => {
  const y = 114 + i * 34;
  return (
    '<text x="30" y="' +
    y +
    '">' +
    (names[k] ?? k) +
    '</text><rect x="297" y="' +
    (y - 11) +
    '" width="' +
    ((v / maxBreakdown) * 462).toFixed(1) +
    '" height="12" rx="2" fill="#be6a43"/><text x="872" text-anchor="end" y="' +
    y +
    '" font-weight="600">' +
    count(v) +
    "</text>"
  );
});
const parts: [string, number, string][] = [
  ["Constant / absent", d.constantBody, "#345571"],
  ["Direct argument", d.directArgument, "#7f9aaf"],
  ["Object / array", d.aggregate, "#64b3a0"],
  ["Computed", d.computed, "#156c5d"],
];
let cursor = 30;
const split = parts.map(([k, v, fill], i) => {
  const x = 30 + i * 214,
    start = cursor,
    w = (840 * v) / n;
  cursor += w;
  return (
    '<rect x="' +
    start.toFixed(2) +
    '" y="372" width="' +
    w.toFixed(2) +
    '" height="21" fill="' +
    fill +
    '"/><rect x="' +
    x +
    '" y="418" width="10" height="10" rx="2" fill="' +
    fill +
    '"/><text x="' +
    (x + 16) +
    '" y="429">' +
    k +
    '</text><text x="' +
    (x + 16) +
    '" y="458" font-size="22" font-weight="600">' +
    count(v) +
    "</text>"
  );
});
write(
  "coverage.svg",
  [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 486" width="900" height="486" role="img" aria-labelledby="title desc">',
    '<title id="title">Production translation inventory</title>',
    '<desc id="desc">The largest first blocker is ' +
      problems[0][0] +
      " with " +
      count(maxBreakdown) +
      " bodies. " +
      count(d.computed) +
      " of the " +
      count(n) +
      " translated bodies are computed expressions.</desc>",
    '<rect width="900" height="486" rx="12" fill="#f6f8f7"/><g font-family="system-ui,sans-serif" fill="#142e3b" font-size="16">',
    '<text x="30" y="41" font-size="23" font-weight="650">Where translation stopped</text>',
    '<text x="30" y="70" fill="#395761">Six most frequent first blockers among ' +
      count(den - n) +
      " unsupported bodies</text>",
    ...bars,
    '<path d="M30 310H870" stroke="#ced9dc"/>',
    '<text x="30" y="351" font-size="23" font-weight="650">What the ' +
      count(n) +
      " candidates return</text>",
    ...split,
    "</g></svg>",
    "",
  ].join("\n"),
);
const data = {
  summary,
  rows,
  problems,
  features: byFeature,
  issues,
  proofs: proofs.records.map(({ id, source, requires, ensures, translation }) => ({
    id,
    source,
    requires,
    ensures,
    translation,
  })),
  numbers: finite.records.map(({ project, name, source, outcome, model }) => ({
    project,
    name,
    source,
    outcome,
    model,
  })),
};
if (process.argv.includes("--data")) {
  mkdirSync(resolve(here, "../../.cache/analysis"), { recursive: true });
  writeFileSync(resolve(here, "../../.cache/analysis/report.json"), JSON.stringify(data));
}
console.log(
  rows.length,
  "snapshots,",
  count(den),
  "bodies,",
  count(n),
  "translated,",
  high.length,
  "type counterexamples",
);
