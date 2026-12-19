// Minimal TypeScript loader for unit tests of server modules (no build step):
// transpiles .ts with the project's own `typescript`, resolves '@/...' and extension-less imports.
// Test-only; never used by the application.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const ts = require(path.join(FRONTEND, 'node_modules', 'typescript'));

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  let req = request;
  if (req.startsWith('@/')) req = path.join(FRONTEND, req.slice(2));
  if (req.startsWith('.') || path.isAbsolute(req)) {
    const base = path.isAbsolute(req) ? req : path.resolve(path.dirname(parent?.filename || FRONTEND), req);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
  }
  try {
    return origResolve.call(this, req, parent, ...rest);
  } catch (e) {
    // Packages used by the app live in frontend/node_modules.
    return origResolve.call(this, path.join(FRONTEND, 'node_modules', req), parent, ...rest);
  }
};

for (const ext of ['.ts', '.tsx']) {
  require.extensions[ext] = function (mod, filename) {
    const src = fs.readFileSync(filename, 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
      fileName: filename,
    });
    mod._compile(out.outputText, filename);
  };
}

module.exports = { FRONTEND };
