// Stream one JSON line per file to count.py. No upstream source is published.
import assert from "node:assert/strict";
import { hash } from "../../src/parse.ts";
import { type Case } from "../corpus/cases.ts";
import { selected, original, patch, describe, metadata } from "../corpus/selected.ts";

const groups = new Map<string, Case[]>();
for (const c of selected([])) {
  const key = c.project + "/" + c.path;
  const group = groups.get(key) ?? [];
  group.push(c);
  groups.set(key, group);
}

for (const [file, group] of groups) {
  const before = await original(group[0]);
  const source = metadata(group[0]);
  assert.equal(hash(before), source.hash);
  let after = before;
  const edits = [];
  for (const c of group.sort((a, b) => b.line - a.line)) {
    // Each individual proof refers to one patch on the untouched file.
    const isolated = patch(c, before);
    const together = patch(c, after);
    assert.deepEqual(together.comments, isolated.comments);
    edits.push({ id: describe(c), sha256: hash(isolated.text), comments: isolated.comments });
    after = together.text;
  }
  let restored = after;
  for (const edit of edits.slice().reverse()) {
    for (const comment of edit.comments) restored = restored.replace(comment, "");
  }
  assert.equal(hash(restored), hash(before));
  const url = "https://github.com/" + source.repo + "/blob/" + source.sha + "/" + source.path;
  console.log(JSON.stringify({ file, url, before, after, edits }));
}
