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
    result, result.exports, (name) => {
      if (name === 'electron' && electron) return electron;
      if (name === 'virtual:tft-data-pack') {
        const current = require('../../S19/current.json');
        return { bundle: { current, catalog: require(`../../S19/${current.catalog}`),
          rules: require(`../../S19/${current.rules}`), comps: require(`../../S19/${current.comps}`) },
          liveStats: require(`../../S19/${current.live_stats}`) };
      }
      return require(name);
    }, __dirname,
  );
  return result.exports;
}

module.exports = { loadSource };
