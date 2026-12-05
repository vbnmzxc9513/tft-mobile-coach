const { buildSync } = require('esbuild');

function loadSource(file, electron) {
  const [{ text }] = buildSync({
    entryPoints: [file],
    absWorkingDir: require('node:path').join(__dirname, '..'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false,
  }).outputFiles;
  const result = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', text)(
    result, result.exports, (name) => name === 'electron' && electron ? electron : require(name), __dirname,
  );
  return result.exports;
}

module.exports = { loadSource };
