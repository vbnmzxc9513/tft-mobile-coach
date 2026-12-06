import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { syncAssets } from './sync-assets.mjs';

function buildFixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'tft-android-assets-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repo, 'desktop/dist'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'desktop/dist/index.html'), '<html></html>');
  fs.writeFileSync(path.join(repo, 'desktop/package.json'), '{"version":"1.2.3"}');
  const source = path.join(repo, 'S19');
  fs.mkdirSync(source);
  const target = path.join(repo, 'android/app/src/main/assets/S19');
  const manifest = { patch: '19.7', updated_at: '2026-12-06T00:00:00Z', sha256: {} };
  function add(field, name, explicit = true) {
    const data = JSON.stringify({ example: field });
    if (explicit) manifest[field] = name;
    manifest.sha256[name] = createHash('sha256').update(data).digest('hex');
    fs.writeFileSync(path.join(source, name), data);
  }
  function saveManifest() {
    fs.writeFileSync(path.join(source, 'current.json'), JSON.stringify(manifest));
  }
  return { repo, source, target, manifest, add, saveManifest };
}

test('syncs renamed files and their exact bytes, dropping stale assets', (t) => {
  const fixture = buildFixture(t);
  const files = ['catalog', 'rules', 'comps', 'live_stats', 'fingerprints', 'vision_config'];
  for (const field of files) fixture.add(field, `custom-${field}.json`);
  fixture.saveManifest();
  fs.mkdirSync(fixture.target, { recursive: true });
  fs.writeFileSync(path.join(fixture.target, '19.1-comps.json'), '{}');

  syncAssets(fixture.repo);

  const expected = ['current.json', ...files.map((field) => fixture.manifest[field])].sort();
  assert.deepEqual(fs.readdirSync(fixture.target).sort(), expected);
  for (const name of expected) {
    assert.deepEqual(fs.readFileSync(path.join(fixture.target, name)), fs.readFileSync(path.join(fixture.source, name)));
  }
});

test('derives only signed legacy paths and permits older packs without vision_config', (t) => {
  const fixture = buildFixture(t);
  for (const suffix of ['catalog', 'rules', 'comps', 'live-stats', 'fingerprints']) {
    fixture.add(suffix, `19.7-${suffix}.json`, false);
  }
  fs.writeFileSync(path.join(fixture.source, 'vision-config.json'), '{}');
  fixture.saveManifest();

  syncAssets(fixture.repo);
  assert.deepEqual(fs.readdirSync(fixture.target).sort(), ['current.json', ...Object.keys(fixture.manifest.sha256)].sort());

  fixture.add('vision_config', 'vision-config.json', false);
  fixture.saveManifest();
  syncAssets(fixture.repo);
  assert.ok(fs.existsSync(path.join(fixture.target, 'vision-config.json')));
});

test('rejects unsafe, unsigned, missing and mixed-generation files before replacing assets', (t) => {
  const fixture = buildFixture(t);
  for (const field of ['catalog', 'rules', 'comps', 'live_stats', 'fingerprints']) {
    fixture.add(field, `custom-${field}.json`);
  }
  fixture.saveManifest();
  syncAssets(fixture.repo);
  const original = fs.readFileSync(path.join(fixture.target, 'current.json'));
  const comps = fixture.manifest.comps;

  for (const filename of ['../comps.json', 'dir\\comps.json', '%2Fescape.json', 'Current.json', 'NUL.json',
    'CUSTOM-CATALOG.json', 'comps.json\n', '', null]) {
    fixture.manifest.comps = filename;
    fixture.saveManifest();
    assert.throws(() => syncAssets(fixture.repo), /Invalid or duplicate data pack filename/);
  }
  delete fixture.manifest.comps;
  fixture.saveManifest();
  assert.throws(() => syncAssets(fixture.repo), /Missing valid data pack SHA-256/);
  fixture.manifest.comps = comps;
  fixture.saveManifest();
  fs.writeFileSync(path.join(fixture.source, comps), '{}');
  assert.throws(() => syncAssets(fixture.repo), /Data pack SHA-256 mismatch/);
  fs.unlinkSync(path.join(fixture.source, comps));
  assert.throws(() => syncAssets(fixture.repo), { code: 'ENOENT' });
  assert.deepEqual(fs.readFileSync(path.join(fixture.target, 'current.json')), original);
});
