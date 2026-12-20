import { API, ScriptTarget, ModuleKind, JsxEmit } from "typescript/async";
import ts from "ts-parser";
import { basename } from "node:path";
const modern = new API();
export function close() {
  return modern.close();
}
const settings = {
  target: ScriptTarget.ES2022,
  module: ModuleKind.ESNext,
  jsx: JsxEmit.Preserve,
  allowJs: true,
  removeComments: true,
};
const settings5: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  jsx: ts.JsxEmit.Preserve,
  allowJs: true,
  removeComments: true,
};
export const compilers = ["5.9.3", "7.1.2"] as const;
export async function transpile(file: string, text: string, version: (typeof compilers)[number]) {
  const options = { fileName: basename(file), reportDiagnostics: true };
  const result =
    version === "7.1.2"
      ? await modern.transpileModule(text, { ...options, compilerOptions: settings })
      : ts.transpileModule(text, { ...options, compilerOptions: settings5 });
  return { code: result.outputText, diagnostics: result.diagnostics?.map((d) => d.code) ?? [] };
}
