const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { buildSync } = require('esbuild');

const [{ text: bundleCode }] = buildSync({
  stdin: {
    contents: `
      export * from './electron/packManifest';
      export {
        clearS19Cache,
        getActiveDataPackStatus,
        getHotDataPackDir,
        getPreviousDataPackDir,
        loadFingerprints,
        loadS19Bundle,
        loadVisionConfig,
        resolveS19Dir,
      } from './electron/s19Data';
      export { checkAndUpdateDataPack } from './electron/dataPackService';
    `,
    resolveDir: path.join(__dirname, '..'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  write: false,
}).outputFiles;

const PACK_SUFFIXES = [
  ['catalog', 'catalog'],
  ['rules', 'rules'],
  ['comps', 'comps'],
  ['live_stats', 'live-stats'],
  ['fingerprints', 'fingerprints'],
  ['vision_config', 'vision-config'],
];

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makePackFixture(patch, updatedAt, { legacy = false, vision = true, upperHex = false } = {}) {
  const hashes = {};
  const manifest = {
    set: 19,
    title_zh_tw: `Set 19 (${patch})`,
    patch,
    live_patch: patch,
    data_dragon_build: '16.23.1',
    checked_on: updatedAt.slice(0, 10),
    ...(legacy ? {} : { updated_at: updatedAt }),
    sha256: hashes,
  };
  const files = {};

  for (const [field, suffix] of PACK_SUFFIXES) {
    if (field === 'vision_config' && !vision) continue;
    const filename = !legacy
      ? `snapshot-${suffix}-${patch}.json`
      : field === 'vision_config'
        ? 'vision-config.json'
        : `${patch}-${suffix}.json`;

    let payload;
    if (field === 'catalog') {
      payload = {
        set: 19,
        patch,
        title_zh_tw: `Set 19 (${patch})`,
        data_dragon_build: '16.23.1',
        counts: {},
        champions: [],
        traits: [],
        components: [],
        craftable_items: [],
        items: [],
        augments: [],
        encounters: [],
        marker: `${patch}/${field}`,
      };
    } else if (field === 'fingerprints') {
      payload = {
        set: 19,
        patch,
        dims: { champions: [1, 1], augments: [1, 1], items: [1, 1] },
        champions: {},
        augments: {},
        items: {},
        marker: `${patch}/${field}`,
      };
    } else if (field === 'comps') {
      payload = { set: 19, patch, note: '', comps: [], marker: `${patch}/${field}` };
    } else if (field === 'live_stats') {
      payload = {
        set: 19,
        patch,
        updatedAt,
        totalBoardsAnalyzed: 100,
        champions: {},
        items: {},
        traits: {},
        augments: {},
        liveComps: [],
        marker: `${patch}/${field}`,
      };
    } else {
      payload = { patch, marker: `${patch}/${field}` };
    }

    const bytes = Buffer.from(JSON.stringify(payload), 'utf-8');
    if (!legacy) manifest[field] = filename;
    const digest = sha256(bytes);
    hashes[filename] = upperHex ? digest.toUpperCase() : digest;
    files[filename] = bytes;
  }

  return {
    manifest,
    files,
    manifestBytes() {
      return Buffer.from(JSON.stringify(this.manifest), 'utf-8');
    },
    writeToDir(dir) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'current.json'), this.manifestBytes());
      for (const [name, buf] of Object.entries(this.files)) {
        fs.writeFileSync(path.join(dir, name), buf);
      }
    },
  };
}

function createEnv(context, bundledFixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tft-data-pack-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, 'user-data');
  const bundledDir = path.join(root, 'S19');
  fs.mkdirSync(userData, { recursive: true });
  bundledFixture.writeToDir(bundledDir);

  const electron = {
    app: {
      getPath: () => userData,
      getAppPath: () => path.join(root, 'desktop'),
    },
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', bundleCode)(
    mod,
    mod.exports,
    (name) => (name === 'electron' ? electron : require(name)),
    __dirname,
  );
  return { ...mod.exports, root, userData, bundledDir };
}

function mockPackServer(context, remoteFixture) {
  const requested = [];
  context.mock.method(globalThis, 'fetch', async (url) => {
    const pathname = new URL(url).pathname.replace(/^\/+/, '');
    requested.push(pathname);
    const bytes = pathname === 'current.json' ? remoteFixture.manifestBytes() : remoteFixture.files[pathname];
    if (!bytes) {
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
  });
  return requested;
}

test('parsePackManifest accepts signed modern, legacy, and uppercase-hex manifests and real bundled S19', (context) => {
  const bundled = makePackFixture('19.2', '2026-12-06T08:00:00Z');
  const env = createEnv(context, bundled);

  const modern = env.parsePackManifest(bundled.manifestBytes());
  assert.equal(modern.patch, '19.2');
  assert.equal(modern.files.catalog, 'snapshot-catalog-19.2.json');
  assert.equal(modern.files.vision_config, 'snapshot-vision-config-19.2.json');

  const upper = env.parsePackManifest(makePackFixture('19.3', '2026-12-07T08:00:00Z', { upperHex: true }).manifestBytes());
  assert.match(upper.hashes[upper.files.rules], /^[a-f0-9]{64}$/);

  const legacyNoVision = makePackFixture('19.3', '2026-12-07', { legacy: true, vision: false });
  const parsedLegacyNoVision = env.parsePackManifest(legacyNoVision.manifestBytes());
  assert.equal(parsedLegacyNoVision.files.rules, '19.3-rules.json');
  assert.equal(parsedLegacyNoVision.files.vision_config, undefined);

  const legacyWithVision = makePackFixture('19.4', '2026-12-08', { legacy: true, vision: true });
  const parsedLegacyWithVision = env.parsePackManifest(legacyWithVision.manifestBytes());
  assert.equal(parsedLegacyWithVision.files.vision_config, 'vision-config.json');

  // Verify the real repository S19 pack passes strict validation.
  const repoS19Dir = path.resolve(__dirname, '../../S19');
  const repoValidated = env.validatePackDir(repoS19Dir);
  assert.ok(repoValidated.validated.patch.length > 0);
  assert.ok(repoValidated.fileBuffers[repoValidated.validated.files.catalog].length > 0);
});

test('parsePackManifest rejects missing patch, bad timestamps, missing/invalid sha256, unsafe paths, device names, and duplicates', (context) => {
  const base = makePackFixture('19.2', '2026-12-06T08:00:00Z');
  const env = createEnv(context, base);

  // Missing or blank patch
  for (const badPatch of [undefined, '', '   ', 19]) {
    const m = structuredClone(base.manifest);
    if (badPatch === undefined) delete m.patch;
    else m.patch = badPatch;
    assert.throws(() => env.parsePackManifest(JSON.stringify(m)), /版號/);
  }

  // Bad timestamps
  for (const badTime of ['', 'not-a-date', '2026-02-30', '2026/12/06']) {
    const m = structuredClone(base.manifest);
    m.updated_at = badTime;
    m.checked_on = badTime;
    assert.throws(() => env.parsePackManifest(JSON.stringify(m)), /時間|日期/);
  }

  // Missing sha256 object
  const noSha = structuredClone(base.manifest);
  delete noSha.sha256;
  assert.throws(() => env.parsePackManifest(JSON.stringify(noSha)), /sha256/i);

  // Missing or invalid sha256 entry for a referenced file
  for (const badHash of [undefined, '', 'abcd', 'g'.repeat(64), '0'.repeat(63), 12345]) {
    const m = structuredClone(base.manifest);
    if (badHash === undefined) delete m.sha256[m.rules];
    else m.sha256[m.rules] = badHash;
    assert.throws(() => env.parsePackManifest(JSON.stringify(m)), /SHA-256/);
  }

  // Unsafe filenames, path traversal, absolute paths, Windows device names, reserved & duplicate names
  const invalidFilenames = [
    '../rules.json',
    'dir/rules.json',
    'dir\\rules.json',
    '/etc/passwd.json',
    'C:\\rules.json',
    '%2Fescape.json',
    'rules..json',
    '.hidden.json',
    'rules.txt',
    'rules.json\n',
    'current.json',
    'Current.json',
    'CON.json',
    'prn.json',
    'AUX.json',
    'nul.extra.json',
    'COM1.json',
    'LPT9.json',
    '',
    null,
  ];
  for (const badName of invalidFilenames) {
    const m = structuredClone(base.manifest);
    m.rules = badName;
    if (typeof badName === 'string') {
      m.sha256[badName] = 'a'.repeat(64);
    }
    assert.throws(() => env.parsePackManifest(JSON.stringify(m)), /檔名/, `expected rejection for ${String(badName)}`);
  }

  // Case-insensitive and exact duplicate across fields
  for (const dupName of [base.manifest.catalog, 'SNAPSHOT-CATALOG-19.2.json']) {
    const dup = structuredClone(base.manifest);
    dup.rules = dupName;
    dup.sha256[dup.rules] = 'b'.repeat(64);
    assert.throws(() => env.parsePackManifest(JSON.stringify(dup)), /重複/);
  }
});

test('checkAndUpdateDataPack stops before downloading files on malformed or unsigned manifests', async (context) => {
  const bundled = makePackFixture('19.2', '2026-12-06T08:00:00Z');
  const env = createEnv(context, bundled);

  // Missing sha256 hash on remote manifest
  const unsignedRemote = makePackFixture('19.3', '2026-12-07T08:00:00Z');
  delete unsignedRemote.manifest.sha256[unsignedRemote.manifest.comps];
  const req1 = mockPackServer(context, unsignedRemote);
  const res1 = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res1.status, 'error');
  assert.match(res1.message, /SHA-256/);
  assert.deepEqual(req1, ['current.json']);

  // Path traversal in remote manifest
  const traversalRemote = makePackFixture('19.3', '2026-12-07T08:00:00Z');
  traversalRemote.manifest.rules = '../escape.json';
  traversalRemote.manifest.sha256['../escape.json'] = 'a'.repeat(64);
  const req2 = mockPackServer(context, traversalRemote);
  const res2 = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res2.status, 'error');
  assert.deepEqual(req2, ['current.json']);
  assert.equal(env.getActiveDataPackStatus().patch, '19.2');
});

test('checkAndUpdateDataPack rejects hash mismatch and invalid JSON without touching active pack or leaving staging', async (context) => {
  const bundled = makePackFixture('19.2', '2026-12-06T08:00:00Z');
  const env = createEnv(context, bundled);

  // Hash mismatch
  const tampered = makePackFixture('19.3', '2026-12-07T08:00:00Z');
  tampered.files[tampered.manifest.rules] = Buffer.from(JSON.stringify({ patch: '19.3', tampered: true }), 'utf-8');
  mockPackServer(context, tampered);
  const res1 = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res1.status, 'error');
  assert.match(res1.message, /SHA-256/);
  assert.equal(env.getActiveDataPackStatus().source, 'bundled');
  assert.equal(env.getActiveDataPackStatus().patch, '19.2');
  assert.equal(fs.readdirSync(env.userData).filter((n) => n.startsWith('data-pack-staging')).length, 0);

  // Invalid JSON with matching hash
  const badJson = makePackFixture('19.3', '2026-12-07T08:00:00Z');
  const corruptBytes = Buffer.from('{not valid json', 'utf-8');
  badJson.files[badJson.manifest.comps] = corruptBytes;
  badJson.manifest.sha256[badJson.manifest.comps] = sha256(corruptBytes);
  mockPackServer(context, badJson);
  const res2 = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res2.status, 'error');
  assert.equal(env.getActiveDataPackStatus().source, 'bundled');
  assert.equal(fs.readdirSync(env.userData).filter((n) => n.startsWith('data-pack-staging')).length, 0);
});

test('hot update succeeds, recovers interrupted swap, and falls back to bundled on corrupt/truncated hot pack without mixing files', async (context) => {
  const bundled = makePackFixture('19.2', '2026-12-06T08:00:00Z');
  const active = makePackFixture('19.3', '2026-12-07T08:00:00Z');
  const env = createEnv(context, bundled);

  assert.equal(env.getActiveDataPackStatus().source, 'bundled');
  assert.equal(env.loadS19Bundle().catalog.marker, '19.2/catalog');

  // Install valid hot pack
  const req = mockPackServer(context, active);
  const updated = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(updated.status, 'updated');
  assert.equal(updated.pack.source, 'hot_update');
  assert.equal(updated.pack.patch, '19.3');
  assert.equal(updated.pack.hotPackError, undefined);
  assert.equal(req.length, 1 + Object.keys(active.files).length);
  assert.equal(env.loadS19Bundle().catalog.marker, '19.3/catalog');
  assert.equal(env.loadFingerprints().marker, '19.3/fingerprints');
  assert.equal(env.loadVisionConfig().marker, '19.3/vision_config');

  // Same remote manifest reports up_to_date without downloading pack files
  const reqSame = mockPackServer(context, active);
  const same = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(same.status, 'up_to_date');
  assert.deepEqual(reqSame, ['current.json']);

  // Simulate crash mid-swap: hotDir moved to previousDir
  const hotDir = env.getHotDataPackDir();
  const prevDir = env.getPreviousDataPackDir();
  fs.renameSync(hotDir, prevDir);
  env.clearS19Cache();
  assert.equal(env.getActiveDataPackStatus().source, 'hot_update');
  assert.equal(env.getActiveDataPackStatus().patch, '19.3');
  assert.ok(fs.existsSync(hotDir));

  // Corrupt fingerprints in hotDir -> entire pack must fall back to bundled (no mixed files!)
  fs.writeFileSync(
    path.join(hotDir, active.manifest.fingerprints),
    bundled.files[bundled.manifest.fingerprints],
  );
  env.clearS19Cache();
  const corruptStatus = env.getActiveDataPackStatus();
  assert.equal(corruptStatus.source, 'bundled');
  assert.equal(corruptStatus.patch, '19.2');
  assert.match(corruptStatus.hotPackError, /SHA-256/);
  assert.equal(env.loadS19Bundle().catalog.marker, '19.2/catalog');
  assert.equal(env.loadFingerprints().marker, '19.2/fingerprints');
  assert.equal(env.loadVisionConfig().marker, '19.2/vision_config');

  // Truncate rules file in hotDir -> still falls back cleanly to bundled
  fs.writeFileSync(path.join(hotDir, active.manifest.rules), '{');
  env.clearS19Cache();
  const truncatedStatus = env.getActiveDataPackStatus();
  assert.equal(truncatedStatus.source, 'bundled');
  assert.ok(truncatedStatus.hotPackError);

  // Healing: even if remote serves the same manifest as bundled, hotPackError triggers update and heals hotDir
  mockPackServer(context, bundled);
  const healed = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(healed.status, 'updated');
  assert.equal(healed.pack.source, 'hot_update');
  assert.equal(healed.pack.hotPackError, undefined);
  assert.equal(healed.pack.patch, '19.2');
});

test('hot pack omitting optional vision_config does not mix bundled vision-config.json', async (context) => {
  const bundled = makePackFixture('19.2', '2026-12-06T08:00:00Z', { vision: true });
  const legacyNoVision = makePackFixture('19.3', '2026-12-07', { legacy: true, vision: false });
  const env = createEnv(context, bundled);

  assert.equal(env.loadVisionConfig().marker, '19.2/vision_config');

  mockPackServer(context, legacyNoVision);
  const res = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res.status, 'updated');
  assert.equal(res.pack.source, 'hot_update');
  assert.equal(res.pack.patch, '19.3');
  assert.equal(env.loadS19Bundle().catalog.marker, '19.3/catalog');
  assert.equal(env.loadVisionConfig(), null);
});
