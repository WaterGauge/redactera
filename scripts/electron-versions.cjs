const { execFileSync } = require('node:child_process');

module.exports = function electronVersions() {
  return JSON.parse(execFileSync(require('electron'), ['-p',
    'JSON.stringify({ electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome })'],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true, timeout: 15000 }));
};
