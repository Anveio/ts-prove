// The CLI never executes application code. This benchmark-only control runs
// selected, hash-pinned upstream declarations to check actual counterexamples.
import ts from "ts-parser";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { constants, loadSource, type Source, three, ky, date, history, vscode } from "./fixtures.ts";

function declaration(text: string, target: string, file: string) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const bodies: string[] = [];
  function visit(n: ts.Node) {
    if (ts.isFunctionDeclaration(n) && n.name?.text === target) bodies.push(n.getText(sf));
    if (
      ts.isVariableStatement(n) &&
      n.declarationList.declarations.length === 1 &&
      n.declarationList.declarations[0].name.getText(sf) === target
    )
      bodies.push(n.getText(sf));
    if (ts.isClassDeclaration(n) && n.name?.text === target) bodies.push(n.getText(sf));
    ts.forEachChild(n, visit);
  }
  visit(sf);
  assert.equal(bodies.length, 1);
  return bodies[0];
}
export async function replay(s: Source, model: Record<string, string>) {
  const input = await loadSource(s);
  const name =
    s === history
      ? "MathPrototype"
      : s === date
        ? "hoursToMinutes"
        : s === ky
          ? "isNonNegativeNumber"
          : "clamp";
  assert.ok([history, date, ky, vscode, three].includes(s));
  const names =
    s === history ? ["a", "b"] : s === date ? ["hours"] : s === ky ? ["value"] : ["value", "min", "max"];
  const args = names.map((n) => {
    assert.ok(Object.hasOwn(model, n));
    return Number(model[n]);
  });
  const dependency =
    s === date ? declaration(await loadSource(constants), "minutesInHour", constants.path) + "\n" : "";
  const code =
    dependency +
    declaration(input, name, s.path) +
    "\n;answer=" +
    name +
    (s === history ? ".max" : "") +
    "(...args);";
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const sandbox = { args, exports: {}, answer: undefined as number | boolean | undefined };
  runInNewContext(js, sandbox, { timeout: 2000, contextCodeGeneration: { strings: false, wasm: false } });
  assert.ok(typeof sandbox.answer === "number" || typeof sandbox.answer === "boolean");
  const result = Object.is(sandbox.answer, -0) ? "-0" : String(sandbox.answer);
  assert.equal(result, model.result, "Runtime differs from the solver's counterexample");
  return result;
}
