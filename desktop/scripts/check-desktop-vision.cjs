// Uses Electron's NativeImage crop/resize path with real shops and a controlled
// augment image. No BrowserWindow, screen capture, or AI call.
const { app, nativeImage } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadSource } = require('../tests/load-source.cjs');
const root = path.resolve(__dirname, '../..');
const diagnostics = path.join(root, 'desktop/release/diagnostics/fixture-check');
fs.mkdirSync(diagnostics, { recursive: true });
app.setPath('userData', diagnostics);
app.disableHardwareAcceleration();

app.whenReady().then(() => {
  const { localVisionMatcher, hasGameEvidence } = loadSource('electron/visionEngine.ts', {
    app: { getPath: () => diagnostics, getAppPath: () => path.join(root, 'desktop') },
  });
  const stats = require('../../S19/19.1-live-stats.json');
  const fixtures = require('../tests/fixtures/desktop-shop/manifest.json');
  const results = [];
  const calibration = { shopYOffset: 0, augmentYOffset: 0, showBoxes: false };
  const savedCalibration = require('../tests/fixtures/desktop-shop/calibration.json');
  for (const fixture of fixtures.frames) {
    const original = nativeImage.createFromPath(path.join(__dirname, '../tests/fixtures/desktop-shop', fixture.file));
    assert.equal(original.isEmpty(), false, fixture.file);
    for (const width of [original.getSize().width, 1280, 960]) {
      const image = width === original.getSize().width ? original : original.resize({ width, quality: 'good' });
      const frame = localVisionMatcher.analyzeImage(image, 'TFT  ', true, stats, new Set(), calibration, new Set(), true);
      const actual = frame.shop.map((slot) => slot.championId);
      results.push({ file: fixture.file, width, expected: fixture.shop, actual,
        telemetry: frame.telemetry, expectedTelemetry: fixture.telemetry,
        traits: frame.activeTraits.map(({ traitId, count }) => [traitId, count]),
        expectedTraits: fixture.traits,
        augmentModalActive: frame.augmentModalActive, scores: frame.shop.map((slot) => slot.confidence) });
      if (width === 1280) {
        const calibrated = localVisionMatcher.analyzeImage(image, 'TFT', true, stats, new Set(), savedCalibration);
        assert.deepEqual(calibrated.shop.map(({ championId }) => championId), fixture.shop, fixture.file);
        for (const [field, value] of Object.entries(fixture.telemetry)) {
          assert.equal(calibrated.telemetry[field], value, `${fixture.file}: calibrated ${field}`);
        }
        assert.deepEqual(calibrated.activeTraits.map(({ traitId }) => traitId),
          frame.activeTraits.map(({ traitId }) => traitId), `${fixture.file}: saved row boxes preserve trait icons`);
        assert.equal(calibrated.benchBarVisible, false, 'Shop visibility alone cannot prove an empty bench');
        const screen = localVisionMatcher.analyzeImage(image, '螢幕 1', false, stats, new Set(),
          { ...calibration, regions: { gold: { x: 0.4, y: 0.4, w: 0.035, h: 0.038 } } }, new Set(), true, 'screen');
        assert.equal(hasGameEvidence(screen), true, `${fixture.file}: verify TFT even when no window title is available`);
        assert.equal(screen.telemetry.gold, fixture.telemetry.gold, 'Window-only calibration must not move the screen gold box');
        const boxes = frame.calibrationBoxes;
        for (const id of ['hp', 'gold', 'level', 'round', 'shop:0', 'augment:2', 'bench:8', 'item:0', 'trait:0', 'traitCount:0']) {
          assert.ok(boxes[id], `Calibration editor gets ${id}`);
        }
        const blank = { x: 0.4, y: 0.4, w: 0.035, h: 0.038 };
        const regions = { hp: blank, gold: blank, level: blank, round: blank, 'shop:0': blank };
        const moved = localVisionMatcher.analyzeImage(image, 'TFT  ', true, stats, new Set(), { ...calibration, regions });
        for (const id of ['hp', 'level', 'round']) {
          assert.equal(moved.telemetry[id], fixture.telemetry[id], `Manual ${id} with no valid crop falls back to the HUD`);
        }
        assert.equal(moved.telemetry.gold, null, 'A manually positioned gold box still controls its crop');
        assert.equal(moved.shop[0].championId, null, 'Manual shop box should change the crop');
        assert.equal(moved.shop[1].championId, frame.shop[1].championId, 'Adjacent box stays automatic');
      }
    }
  }
  fs.writeFileSync(path.join(diagnostics, 'results.json'), JSON.stringify(results, null, 2));
  for (const result of results) {
    const label = `${result.file} at ${result.width}px`;
    assert.deepEqual(result.actual, result.expected, label);
    for (const [field, value] of Object.entries(result.expectedTelemetry ?? {})) {
      // On lower resolution windows a number may be unreadable. Check there
      // is no invented value while requiring complete readings at capture size.
      if (result.width === 960 && (field === 'gold' || field === 'hp') && result.telemetry[field] === null) continue;
      assert.equal(result.telemetry[field], value, `${label}: ${field}`);
    }
    assert.equal(result.augmentModalActive, false, label);
    const expectedTraits = new Map(result.expectedTraits);
    for (const [traitId, count] of result.traits) {
      assert.ok(expectedTraits.has(traitId), `${label}: unexpected trait ${traitId}`);
      if (count !== null) assert.equal(count, expectedTraits.get(traitId), `${label}: ${traitId} count`);
    }
    if (result.width >= 1280) {
      for (const [traitId, count] of result.expectedTraits.slice(0, 1)) {
        const observed = result.traits.find(([id]) => id === traitId);
        assert.ok(observed, `${label}: first trait icon`);
        // Resized crops can disagree about a digit. Unknown is safer than
        // choosing whichever crop happens to run first; never accept a wrong count.
        assert.ok(observed[1] === count || (result.width !== 1530 && observed[1] === null), `${label}: first trait count`);
      }
    }
  }

  const windowFixture = fixtures.frames[0];
  // Full screen capture with Windows title/task bars and two occupied reserves.
  // The shop level label is 5: skip weak OCR matches to other digits.
  const reserveImage = nativeImage.createFromPath(path.join(__dirname, '../tests/fixtures/desktop-shop/reserve-2-7.png'));
  const reserveResults = [];
  const reserveTraits = new Map([
    ['DA_IonicSpark19', 3], ['DA_Bodyguard19', 2], ['DA_Prodigy19', 1],
    ['DA_Frontman19', 1], ['DA_Virtuosos19', 1], ['DA_Swiftstriker19', 1], ['DA_KDA19', 1],
  ]);
  for (const width of [reserveImage.getSize().width, 1280, 960]) {
    const image = width === reserveImage.getSize().width ? reserveImage : reserveImage.resize({ width, quality: 'good' });
    const frame = localVisionMatcher.analyzeImage(image, '螢幕 1', true, stats, new Set(), calibration, new Set(), true, 'screen');
    const calibrated = localVisionMatcher.analyzeImage(image, '螢幕 1', true, stats, new Set(), savedCalibration, new Set(), false, 'screen');
    assert.deepEqual(calibrated.shop.map(({ championId }) => championId), frame.shop.map(({ championId }) => championId));
    assert.deepEqual(calibrated.items.map(({ slot, itemId }) => [slot, itemId]), [
      [1, 'DA_Component_GiantsBelt'],
      [2, 'DA_Component_NeedlesslyLargeRod'],
      [3, 'DA_Component_SparringGloves'],
      [4, 'DA_Component_TearOfTheGoddess'],
    ], `${width}: four visible components, no matches in empty slots`);
    assert.deepEqual(frame.shop.map((slot) => slot.championId), ['DA_Ekko19', null, 'DA_Kennen19', null, 'DA_Camille19']);
    assert.ok(frame.telemetry.round === '2-7' || (width < 1280 && frame.telemetry.round === null));
    assert.ok(frame.telemetry.gold === 35 || (width < 1280 && frame.telemetry.gold === null));
    assert.ok(frame.telemetry.level === null || frame.telemetry.level === 5, `${width}: level is correct or unknown`);
    const reserves = frame.benchSlots.filter((slot) => slot.occupied);
    if (width >= 1280) {
      assert.deepEqual(reserves.map((slot) => [slot.slot, slot.starLevel]), [[0, 1], [1, 1]], `${width}: two one-star reserves`);
      assert.deepEqual(calibrated.benchSlots.filter(({ occupied }) => occupied).map(({ slot, starLevel }) => [slot, starLevel]),
        [[0, 1], [1, 1]], `${width}: stale manual boxes do not hide reserves`);
      assert.equal(calibrated.telemetry.hp, 90, `${width}: own health follows the gold plate`);
      assert.equal(calibrated.telemetry.round, '2-7');
      assert.equal(calibrated.telemetry.gold, 35);
      assert.equal(calibrated.telemetry.level, 5, `${width}: level reads despite taskbar or crop offset`);
    } else {
      assert.ok(reserves.length > 0, 'Low-resolution reserve read still has supporting pixels');
      assert.ok(reserves.every((slot) => slot.slot <= 1 && (slot.starLevel === 1 || slot.starLevel === null)), 'Low resolution must not invent reserve identities or stars');
    }
    for (const trait of frame.activeTraits) {
      assert.ok(reserveTraits.has(trait.traitId), `${width}: unexpected trait ${trait.traitId}`);
      if (trait.count != null) assert.equal(trait.count, reserveTraits.get(trait.traitId));
    }
    if (width === reserveImage.getSize().width) assert.equal(frame.activeTraits.length, 7);
    reserveResults.push({ width, telemetry: frame.telemetry, traits: frame.activeTraits, bench: frame.benchSlots });
  }
  fs.writeFileSync(path.join(diagnostics, 'reserve-results.json'), JSON.stringify(reserveResults, null, 2));
  const windowImage = nativeImage.createFromPath(path.join(__dirname, '../tests/fixtures/desktop-shop', windowFixture.file));
  const windowSize = windowImage.getSize();
  const screenSize = { width: windowSize.width, height: windowSize.height + Math.round(windowSize.height * 0.05) };
  const screenPixels = Buffer.alloc(screenSize.width * screenSize.height * 4, 0xff);
  const windowPixels = windowImage.toBitmap();
  windowPixels.copy(screenPixels);
  for (let i = windowPixels.length; i < screenPixels.length; i += 4) screenPixels.fill(37, i, i + 3);
  const screenImage = nativeImage.createFromBitmap(screenPixels, screenSize);
  const original = localVisionMatcher.analyzeImage(windowImage, 'TFT', true, stats, new Set(), calibration, new Set(), true);
  const screenRegions = Object.fromEntries(original.shop.map(({ slot }) => {
    const box = original.calibrationBoxes[`shop:${slot}`];
    const scale = windowSize.height / screenSize.height;
    return [`shop:${slot}`, { ...box, y: (box.y - box.h * 0.09) * scale, h: box.h * 1.18 * scale }];
  }));
  const withTaskbar = localVisionMatcher.analyzeImage(screenImage, '螢幕 1', false, stats, new Set(),
    { ...calibration, screenRegions }, new Set(), false, 'screen');
  assert.deepEqual(withTaskbar.shop.map(({ championId }) => championId), windowFixture.shop, 'A taskbar cannot move shop controls out of the recognition area');

  const fingerprints = require('../../S19/19.1-fingerprints.json');
  const vision = require('../../S19/vision-config.json');
  const largeRegions = {
    'augment:0': { x: 0.24, y: 0.337, w: 0.111, h: 0.323 },
    'augment:1': { x: 0.455, y: 0.334, w: 0.091, h: 0.278 },
    'augment:2': { x: 0.644, y: 0.318, w: 0.124, h: 0.312 },
  };
  const expectedAugments = [
    ['DA_DangerousDuet', '銀級'],
    ['DA_DangerousDuetII', '金級'],
    ['DA_DangerousDuetIII', '稜鏡'],
  ];
  const size = { width: 1280, height: 720 };
  const paintAugment = (bitmap, id, slot) => {
    const bounds = largeRegions[`augment:${slot}`];
    const { w, h } = vision.desktop_16x9.augmentSlots[slot];
    const left = Math.round(bounds.x * size.width);
    const top = Math.round(bounds.y * size.height);
    const width = Math.round(w * size.width);
    const height = Math.round(h * size.height);
    const [cols, rows] = fingerprints.dims.augments;
    const vector = fingerprints.augments[id];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const color = (Math.floor(y * rows / height) * cols + Math.floor(x * cols / width)) * 3;
        const pixel = ((top + y) * size.width + left + x) * 4;
        bitmap[pixel] = vector[color + 2];
        bitmap[pixel + 1] = vector[color + 1];
        bitmap[pixel + 2] = vector[color];
      }
    }
  };
  const augmentFrame = (count) => {
    const bitmap = Buffer.alloc(size.width * size.height * 4, 0xff);
    for (let i = 0; i < bitmap.length; i += 4) bitmap.fill(24, i, i + 3);
    expectedAugments.slice(0, count).forEach(([id], slot) => paintAugment(bitmap, id, slot));
    const image = nativeImage.createFromBitmap(bitmap, size);
    return localVisionMatcher.analyzeImage(image, 'TFT', true, stats, new Set(),
      { ...calibration, regions: largeRegions });
  };
  assert.equal(augmentFrame(1).augmentModalActive, false, 'One icon cannot certify the augment picker');
  const augments = augmentFrame(3);
  assert.equal(augments.augmentModalActive, true, 'Find the row of icons inside large manual boxes');
  assert.deepEqual(augments.augments.map(({ augmentId, rarityLabel }) => [augmentId, rarityLabel]), expectedAugments);

  console.log(`PASS: ${results.length + reserveResults.length} native/resized frames, ${(results.length + reserveResults.length) * 5} shop slots, saved calibration, items, reserves and oversized augment crops`);
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
