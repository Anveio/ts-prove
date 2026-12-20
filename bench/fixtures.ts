import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { hash } from "../src/parse.ts";
import assert from "node:assert/strict";
export type Source = { repo: string; sha: string; path: string; hash: string };
export const history: Source = {
  repo: "microsoft/TypeScript",
  sha: "85ead1e043a7c9102af81510166d865bcbc46de0",
  path: "src/services/core/mathPrototype.ts",
  hash: "408f9ac51cfca768d986fe0faefc886020b4c2e27414d12af80c0dfdf5260850",
};
export const vscode: Source = {
  repo: "microsoft/vscode",
  sha: "281d13b6dbb0010824c5a15b782d9f71639e9008",
  path: "src/vs/base/common/numbers.ts",
  hash: "2598d701b60fe02af4e6c9b44c2d71cd084ebcf3a2097b4ce7e30b56daef7fe7",
};
export const three: Source = {
  repo: "mrdoob/three.js",
  sha: "3927a1ffcee160651548290b611850d55962bc1b",
  path: "src/math/MathUtils.js",
  hash: "6be813293105cfcd00031d4b89806aaff0a4c844d14ae7b9b928944d2d4d63bf",
};
export const ky: Source = {
  repo: "sindresorhus/ky",
  sha: "1feef4d0774c3704a5bf1e36f3c9f4e10367b72a",
  path: "source/utils/is.ts",
  hash: "9acfed2fe3a3ba5230dc68fe5d3a5b2f9f0b96d5a737e4766733ffc6bd8bd084",
};
export const date: Source = {
  repo: "date-fns/date-fns",
  sha: "a9739fb3e5384a810e90d7376446f6d84ecc5029",
  path: "pkgs/core/src/hoursToMinutes/index.ts",
  hash: "2ea62f168ec32ad43d9f1d5f02ee30a2621aad15281671637f3c49fc01889ffe",
};
export const constants: Source = {
  ...date,
  path: "pkgs/core/src/constants/index.ts",
  hash: "aea1c60f9bdb446d9acc2099e4eecba797238925873cb654dae7f37dd7e19f47",
};
export type Patch = { needle: string; clauses: string[] };
export type Fixture = { source: Source; id: string; patches: Patch[]; native: boolean };
export const oldMath: Fixture = {
  source: history,
  id: "typescript-2014",
  native: true,
  patches: [
    {
      needle: "        public static max(",
      clauses: [
        "@requires u32(a) && u32(b)",
        "@ensures a <= result",
        "@ensures b <= result",
        "@ensures !(a < b) || result === b",
        "@ensures !(b <= a) || result === a",
      ],
    },
    {
      needle: "        public static min(",
      clauses: [
        "@requires u32(a) && u32(b)",
        "@ensures result <= a",
        "@ensures result <= b",
        "@ensures !(a <= b) || result === a",
        "@ensures !(b < a) || result === b",
      ],
    },
  ],
};
export const clamp = (source: Source, native: boolean): Fixture => ({
  source,
  native,
  id: (source === three ? "three" : "vscode") + (native ? "-u32" : "-finite"),
  patches: [
    {
      needle: source === three ? "function clamp(" : "export function clamp(",
      clauses: [
        native
          ? "@requires u32(value) && u32(min) && u32(max) && min <= max"
          : "@requires Number.isFinite(value) && Number.isFinite(min) && Number.isFinite(max) && min <= max",
        "@ensures min <= result",
        "@ensures result <= max",
        "@ensures !(value < min) || result === min",
        "@ensures !(max < value) || result === max",
        "@ensures !(min <= value) || (!(value <= max) || result === value)",
      ],
    },
  ],
});
export const hours: Fixture = {
  source: date,
  id: "date-fns",
  native: true,
  patches: [
    {
      needle: "export function hoursToMinutes(",
      clauses: [
        "@requires u32(hours) && hours <= 71582788",
        "@ensures result === hours * 60",
        "@ensures result <= 4294967295",
      ],
    },
  ],
};
export const nonnegative: Fixture = {
  source: ky,
  id: "ky",
  native: false,
  patches: [
    {
      needle: "export const isNonNegativeNumber ",
      clauses: [
        "@ensures !result || typeof value === 'number'",
        "@ensures !result || !Number.isNaN(value)",
        "@ensures !(typeof value === 'number' && value < 0) || !result",
        "@ensures !(typeof value === 'number' && value === Infinity) || result",
      ],
    },
  ],
};
export const fixtures = [
  oldMath,
  clamp(vscode, true),
  clamp(three, true),
  hours,
  clamp(vscode, false),
  clamp(three, false),
  nonnegative,
];
export function location(source: Source) {
  return resolve(import.meta.dirname, "../.cache/sources", source.sha, source.path);
}
async function download(s: Source) {
  const url = "https://raw.githubusercontent.com/" + s.repo + "/" + s.sha + "/" + s.path;
  for (let attempt = 0; ; attempt++) {
    let response: Response | undefined;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      throw Error("Fetch failed at " + s.repo + "/" + s.path + " " + response.status);
    } catch (e) {
      if (attempt >= 2 || (response && !response.ok && response.status !== 429 && response.status < 500))
        throw e;
      await Bun.sleep(500 * 2 ** attempt);
    }
  }
}
export async function loadSource(s: Source) {
  const file = location(s);
  if (!existsSync(file)) {
    const bytes = await download(s);
    assert.equal(hash(bytes.toString()), s.hash, "Upstream content differs from the pinned bytes");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  const code = readFileSync(file, "utf8");
  assert.equal(hash(code), s.hash, "Source checksum mismatch");
  return code;
}
// Keep next-line directives next to the line they govern. Moving a proof
// between a lint suppression and its declaration preserves tsc output but
// can break the upstream lint build. Also retain the nearest JSDoc block.
const directive =
  /^(?:\/\/|\/\*)\s*(?:eslint-disable-next-line|@ts-(?:ignore|expect-error)|tslint:disable-next-line|biome-ignore|deno-lint-ignore|prettier-ignore|(?:istanbul|c8|v8) ignore next)\b/;
function annotationStart(text: string, target: number) {
  let at = target;
  const start = (end: number) =>
    Math.max(text.lastIndexOf("\n", end - 1), text.lastIndexOf("\r", end - 1)) + 1;
  let documentation = false;
  while (at > 0) {
    const before = text.slice(0, at).trimEnd();
    if (!before) break;
    const line = start(before.length);
    const last = before.slice(line).trimStart();
    if (directive.test(last) && (last.startsWith("//") || last.indexOf("*/") === last.length - 2)) {
      at = line;
      continue;
    }
    if (documentation || !before.endsWith("*/")) break;
    const doc = before.lastIndexOf("/**");
    if (doc < 0 || before.indexOf("*/", doc) !== before.length - 2) break;
    const first = start(doc);
    if (before.slice(first, doc).trim()) break;
    documentation = true;
    at = first;
  }
  return at;
}

export function annotate(original: string, patches: Patch[]) {
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const comments: string[] = [];
  let text = original;
  for (const { needle, clauses } of patches) {
    const indent = needle.match(/^\s*/)![0];
    const comment = ["/**", ...clauses.map((c) => " * " + c), " */"].map((s) => indent + s + eol).join("");
    assert.equal(text.split(needle).length, 2, "Target must occur exactly once");
    assert.ok(!text.includes(comment));
    const at = annotationStart(text, text.indexOf(needle));
    text = text.slice(0, at) + comment + text.slice(at);
    comments.push(comment);
  }
  const restored = comments.reduce((s, c) => s.replace(c, ""), text);
  assert.equal(hash(restored), hash(original), "Non-comment edit");
  return { text, comments };
}
export async function prepare(f: Fixture) {
  const original = await loadSource(f.source);
  const includes = new Map<string, string>();
  if (f.source.repo === date.repo) includes.set(location(constants), await loadSource(constants));
  return { file: location(f.source), original, ...annotate(original, f.patches), includes };
}
