import ts from "ts-parser";
import assert from "node:assert/strict";
import { hash } from "../src/parse.ts";

// Compare the emitted files, and ask a real checker for the JS parameter types.
// This is an isolated transform, not a build of the parent application.
export function checkEdit(fileName: string, original: string, annotated: string) {
  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    allowJs: true,
    checkJs: true,
    removeComments: true,
    noResolve: true,
    noLib: true,
  };
  function output(input: string) {
    const t = ts.transpileModule(input, { fileName, compilerOptions, reportDiagnostics: true });
    assert.deepEqual(t.diagnostics?.map((d) => d.code) ?? [], []);
    assert.ok(t.outputText.length > 0);
    return hash(t.outputText);
  }
  const emitted = output(original);
  assert.equal(output(annotated), emitted, "Adding a contract changed the isolated JS output");
  function signature(input: string) {
    const file = ts.createSourceFile(fileName, input, ts.ScriptTarget.Latest, true);
    const host = ts.createCompilerHost(compilerOptions);
    host.getSourceFile = (path) => (path === fileName ? file : undefined);
    const program = ts.createProgram([fileName], compilerOptions, host);
    const checker = program.getTypeChecker();
    const decl = file.statements.find(
      (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === "clamp",
    );
    assert.ok(decl);
    return decl.parameters.map((p) => checker.typeToString(checker.getTypeAtLocation(p)));
  }
  let jsParameters: string[] | undefined;
  if (fileName.endsWith(".js")) {
    jsParameters = signature(annotated);
    assert.deepEqual(jsParameters, signature(original));
    assert.deepEqual(jsParameters, ["number", "number", "number"]);
  }
  let callableBodies = 0;
  function visit(n: ts.Node) {
    if (ts.isFunctionLike(n) && "body" in n && n.body) ++callableBodies;
    ts.forEachChild(n, visit);
  }
  visit(ts.createSourceFile(fileName, original, ts.ScriptTarget.Latest, true));
  return { typescript: ts.version, identicalJavaScriptSha256: emitted, jsParameters, callableBodies };
}
