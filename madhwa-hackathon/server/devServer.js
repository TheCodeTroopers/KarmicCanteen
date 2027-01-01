// Compatibility entry point for existing local launch commands.
const { execFileSync } = require('node:child_process');
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc')], {
  cwd: __dirname,
  stdio: 'inherit'
});
require('./dist/src/server').start();
