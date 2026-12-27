// Reads the web app's own source to find every piece of text it can show, so a screen can't gain a sentence without its translation.

import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const SRC = join(import.meta.dirname, "..", "src");
/** Written by hand here because they're names, codes or data, not sentences to translate. */
const NOT_TEXT = /^(MarginLoop|Kavita \(owner\)|Seller declined|GET|POST|AbortError|Enter|Escape|English|Language · भाषा|Gemini.*\$|ToastProvider.*|\(prefers-color-scheme: dark\))$/;
const LOOKS_LIKE_TEXT = /^(?=.*[a-z]{2})[A-Z“*(≥✓{].*$|^[a-z]+(?: [a-z(“]+)+/;
/** Attributes a person sees or hears. Text in any other attribute is for the browser. */
const SEEN = new Set(["label", "title", "placeholder", "aria-label", "busyLabel", "text", "hint", "alt", "sub", "head"]);

export interface Texts {
  /** Every sentence that needs a translation, and where it is. */
  keys: Map<string, string>;
  /** Words written straight into a screen, where no translation can reach them. */
  bare: string[];
}

export function textsOfTheApp(): Texts {
  const keys = new Map<string, string>();
  const bare: string[] = [];
  const files = globSync("**/*.{ts,tsx}", { cwd: SRC }).filter((f) => !/^lang\/|^i18n|^types|^main/.test(f));
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(join(SRC, file), "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const at = (n: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const visit = (n: ts.Node, translated: boolean) => {
      if (ts.isImportDeclaration(n) || ts.isTypeNode(n)) return;
      if (ts.isJsxText(n) && /[A-Za-z]{2}/.test(n.text) && !NOT_TEXT.test(n.text.trim()) && !/^[\s(]*cm\) ·|cm\) →/.test(n.text)) bare.push(`${at(n)}  ${n.text.trim()}`);
      if (ts.isJsxAttribute(n) && n.initializer && ts.isStringLiteral(n.initializer)) {
        if (SEEN.has(n.name.getText()) && /[A-Za-z]{2}/.test(n.initializer.text) && !NOT_TEXT.test(n.initializer.text)) bare.push(`${at(n)}  ${n.initializer.text}`);
        return;
      }
      if (ts.isCallExpression(n)) {
        const name = n.expression.getText();
        if (["t", "say", "tr"].includes(name)) {
          n.arguments.forEach((a, i) => visit(a, translated || i === 0));
          return;
        }
      }
      if (ts.isBinaryExpression(n) && /[=!]==?/.test(n.operatorToken.getText())) return; // comparing, not showing
      if (ts.isConditionalExpression(n)) {
        visit(n.whenTrue, translated);
        visit(n.whenFalse, translated);
        return;
      }
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        if (translated || (LOOKS_LIKE_TEXT.test(n.text) && !NOT_TEXT.test(n.text))) keys.set(n.text, at(n));
        return;
      }
      ts.forEachChild(n, (c) => visit(c, translated));
    };
    visit(source, false);
  }
  return { keys, bare };
}
