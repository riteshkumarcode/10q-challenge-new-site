// ==============================================================================
// 10Q CHALLENGE LMS — ON-THE-FLY TYPESCRIPT LOADER FOR SCRIPTS
// Location: scripts/lib/ts-loader.js
// ==============================================================================

const ts = require('typescript');
const fs = require('fs');
const path = require('path');

// Register extension for .ts and .tsx files
if (!require.extensions['.ts']) {
  require.extensions['.ts'] = function (module, filename) {
    const content = fs.readFileSync(filename, 'utf8');
    const compiled = ts.transpileModule(content, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        allowJs: true,
      },
      fileName: filename,
    });
    module._compile(compiled.outputText, filename);
  };
}

if (!require.extensions['.tsx']) {
  require.extensions['.tsx'] = function (module, filename) {
    const content = fs.readFileSync(filename, 'utf8');
    const compiled = ts.transpileModule(content, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
        esModuleInterop: true,
      },
      fileName: filename,
    });
    module._compile(compiled.outputText, filename);
  };
}

module.exports = {
  isRegistered: true,
};
