import { readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../src", import.meta.url)));
const paths = readdirSync(root, { recursive: true })
  .filter((name) => /(?<!\.d)\.tsx?$/.test(name))
  .map((name) => name.split(sep).join("/")).sort();
const graph = new Map(paths.map((name) => [name, []]));
const errors = new Set();
const feature = (name) => /^features\/([^/]+)\//.exec(name)?.[1];
const legacyEventUsers = new Set([
  "components/CaptureOverlayWindow.tsx", "components/MediaLightbox.tsx",
  "components/NotifyToastWindow.tsx", "components/UpdateModal.tsx",
]);

function runtime(node) {
  if (ts.isExportDeclaration(node)) {
    const items = node.exportClause;
    return !node.isTypeOnly && (!items || !ts.isNamedExports(items) || items.elements.some((e) => !e.isTypeOnly));
  }
  const clause = node.importClause;
  if (!clause) return true;
  const items = clause.namedBindings;
  return !clause.isTypeOnly && (clause.name || !items || !ts.isNamedImports(items)
    || !items.elements.length || items.elements.some((e) => !e.isTypeOnly));
}

for (const name of paths) {
  const file = resolve(root, name);
  const source = ts.createSourceFile(name, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const pure = /^features\/[^/]+\/domain\//.test(name);
  for (const node of source.statements) {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue;
    const spec = node.moduleSpecifier.text;
    if (!spec.startsWith(".")) {
      if (runtime(node) && /^@tauri-apps\/api\/(core|event)$/.test(spec)
          && (feature(name) || name.startsWith("components/"))
          && !(spec.endsWith("/event") && legacyEventUsers.has(name))) {
        errors.add(name + " must use the IPC adapter instead of " + spec);
      }
      if (pure && /^(react($|\/)|@tauri-apps\/)/.test(spec)) errors.add(name + " depends on " + spec);
      continue;
    }
    const base = relative(root, resolve(dirname(file), spec)).split(sep).join("/").replace(/\.js$/, "");
    const to = [base, base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx"]
      .find((candidate) => graph.has(candidate));
    if (!to) continue;
    if (feature(to) && feature(name) !== feature(to) && !/^features\/[^/]+\/index\.tsx?$/.test(to)) {
      errors.add(name + " must use the public entry point of " + feature(to));
    }
    if (pure && /(^|\/)(App\.tsx|bridge\.ts|components\/|hooks\/|infrastructure\/)/.test(to)) {
      errors.add(name + " depends on " + to);
    }
    if (runtime(node)) graph.get(name).push(to);
  }
}

// Only eager value imports participate in module initialization.
const done = new Set();
const stack = [];
function visit(name) {
  if (done.has(name)) return;
  const start = stack.indexOf(name);
  if (start >= 0) {
    errors.add("Import cycle " + [...stack.slice(start), name].join(" -> "));
    return;
  }
  stack.push(name);
  graph.get(name).forEach(visit);
  stack.pop();
  done.add(name);
}
paths.forEach(visit);
for (const error of errors) console.error(error);
if (errors.size) process.exitCode = 1;
else console.log("Architecture checks passed for " + paths.length + " source files");
