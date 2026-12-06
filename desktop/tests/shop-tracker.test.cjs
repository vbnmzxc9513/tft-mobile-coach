const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const { emptyRoster, updateRosterFromFrame, applyRosterSync, copiesAtStar, getRosterUnits } = loadSource('src/lib/shopTracker.ts');
const s19 = { catalog: require('../../S19/19.1-catalog.json') };
const stats = require('../../S19/19.1-live-stats.json');
const olaf = 'DA_Olaf19';
const regular = [olaf, 'DA_Ashe19', 'DA_Annie19', 'DA_Braum19', 'DA_Alune19'];
const emptyOlaf = [null, ...regular.slice(1)];
let time = 100_000;
function frame({ offers = regular, gold = 10, occupied = {}, round = '2-2', level = 4, traits, highlight } = {}) {
  time += 2_000;
  return {
    tftWindowFound: true, timestamp: time, augmentModalActive: false, items: [],
    telemetry: { round, level, gold },
    shop: offers.map((championId, slot) => ({
      slot, championId, empty: championId === null,
      cost: s19.catalog.champions.find((unit) => unit.id === championId)?.cost,
      upgradeHighlight: slot === 0 ? highlight : null,
    })),
    activeTraits: Object.entries(traits ?? {}).map(([name, count]) => ({ name, count })),
    traitPanelVisible: Boolean(traits),
    hiddenTraitCount: traits ? 0 : undefined,
    benchBarVisible: Object.keys(occupied).length > 0,
    benchSlots: Array.from({ length: 9 }, (_, slot) => ({
      slot, occupied: Object.hasOwn(occupied, slot), starLevel: occupied[slot] ?? null, confidence: 0.9,
    })),
  };
}
const update = (state, input) => updateRosterFromFrame(state, frame(input), s19, stats);
const firstBuy = () => update(update(emptyRoster), { offers: emptyOlaf, gold: 9, occupied: { 0: 1 } });

test('one offer going empty plus gold/bench delta records a buy, while reroll or window occlusion cannot', () => {
  const buy = firstBuy();
  assert.deepEqual(buy.trackedBench.map((unit) => [unit.championId, unit.slot]), [[olaf, 0]]);
  const state = update(emptyRoster);
  const reroll = update(state, { gold: 8, occupied: { 0: 1 }, offers: [null, 'DA_Taric19', 'DA_Ekko19', 'DA_Lux19', 'DA_Elise19'] });
  assert.deepEqual(reroll.knownOwnedIds, []);
  assert.equal(reroll.trackedBench[0].championId, null);
  assert.deepEqual(update(state, { offers: [null, null, null, null, null], gold: 8 }).knownOwnedIds, []);
});

test('three copies merge into one two-star unit with three copies, then sale removes it', () => {
  let state = update(firstBuy(), { occupied: { 0: 1 }, gold: 9 });
  state = update(state, { offers: emptyOlaf, occupied: { 0: 1, 1: 1 }, gold: 8 });
  state = update(state, { occupied: { 0: 1, 1: 1 }, gold: 8 });
  state = update(state, { offers: emptyOlaf, occupied: { 0: 2 }, gold: 7 });
  assert.equal(state.trackedBench.length, 1);
  assert.equal(copiesAtStar(state.trackedBench[0].starLevel), 3);
  assert.equal(state.pending[olaf], 0);
  state = update(state, { offers: emptyOlaf, gold: 10 });
  assert.deepEqual(state.trackedBench, []);
  assert.deepEqual(state.knownOwnedIds, []);
});

test('bench moves preserve identity and combat hiding every bar does not clear the roster', () => {
  const buy = firstBuy();
  const moved = update(buy, { offers: emptyOlaf, gold: 9, occupied: { 6: 1 } });
  assert.equal(moved.trackedBench[0].slot, 6);
  assert.equal(moved.trackedBench[0].championId, olaf);
  const hidden = update(moved, { offers: emptyOlaf, gold: 9 });
  assert.equal(hidden.benchBarVisible, false);
  assert.deepEqual(hidden.trackedBench, moved.trackedBench);
});

test('ownership follows a bench-to-board move corroborated by traits, and a new match clears the old ledger', () => {
  let state = update(firstBuy(), { offers: emptyOlaf, gold: 9, occupied: { 0: 1, 3: 1 } });
  state = update(state, { offers: emptyOlaf, gold: 9, occupied: { 3: 1 }, traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } });
  assert.deepEqual(state.trackedBoard.map((unit) => unit.championId), [olaf]);
  assert.equal(state.trackedBench[0].slot, 3);
  state = update(state, { round: '3-2', level: 6, gold: 20 });
  state = update(state, { round: '1-2', level: 2, gold: 0 });
  assert.equal(state.match, 1);
  assert.deepEqual(state.knownOwnedIds, []);
  assert.deepEqual(state.trackedBench, []);
  assert.deepEqual(state.trackedBoard, []);
});

test('an unmatched occupied slot is unknown until glow, placement, or whitelisted reconciliation corroborates it', () => {
  const loot = update(emptyRoster, { occupied: { 2: 1 } });
  assert.equal(loot.trackedBench[0].championId, null);
  const glow = update(loot, { occupied: { 2: 1 }, highlight: 'upgrade' });
  assert.equal(glow.trackedBench[0].championId, olaf);
  assert.equal(glow.trackedBench[0].source, 'inferred');
  assert.equal(glow.pending[olaf], 1);
  const twoUnknown = update(loot, { occupied: { 2: 1, 3: 1 } });
  const placed = update(twoUnknown, { occupied: { 3: 1 }, traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } });
  assert.equal(placed.trackedBoard[0].championId, olaf);
  const bad = applyRosterSync(loot, '{"board":[],"bench":[{"id":"not-in-catalog","stars":1}]}', s19);
  assert.equal(bad, loot);
  const sync = applyRosterSync(loot, '{"board":[],"bench":[{"id":"歐拉夫","stars":1}]}', s19);
  assert.equal(sync.trackedBench[0].championId, olaf);
  assert.equal(sync.trackedBench[0].source, 'auto');
});

test('the item panel keeps the last observed traits without dropping the inferred board', () => {
  const visible = update(emptyRoster, { traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } });
  const hidden = updateRosterFromFrame(visible, {
    ...frame(), items: [{ itemId: 'DA_Component_BFSword' }],
  }, s19, stats);
  assert.deepEqual(hidden.lastTraits, visible.lastTraits);
  assert.equal(hidden.inferredBoard, visible.inferredBoard);
  assert.deepEqual(hidden.inferredBoard.lockedCertainIds, [olaf]);
});

test('historical board inference expires for scoring while the last display observation is preserved', () => {
  const visible = update(emptyRoster, { traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } });
  assert.deepEqual(getRosterUnits(visible, visible.frame.timestamp).board.map((unit) => unit.championId), [olaf]);
  const hiddenFrame = { ...frame(), timestamp: visible.frame.timestamp + 10_000 };
  const hidden = updateRosterFromFrame(visible, hiddenFrame, s19, stats);
  assert.equal(hidden.inferredBoard, visible.inferredBoard);
  assert.deepEqual(hidden.lastTraits, visible.lastTraits);
  assert.deepEqual(getRosterUnits(hidden, hidden.frame.timestamp).board, []);
});

test('a weaker read invalidates the inference cache even when trait counts are unchanged', () => {
  const visible = update(emptyRoster, { traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } });
  const weakFrame = frame({ traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } });
  weakFrame.activeTraits = weakFrame.activeTraits.map((trait) => ({ ...trait, confidence: 0.4 }));
  const weak = updateRosterFromFrame(visible, weakFrame, s19, stats);
  assert.notEqual(weak.inferenceKey, visible.inferenceKey);
  assert.deepEqual(weak.inferredBoard.lockedCertainIds, []);
  assert.deepEqual(getRosterUnits(weak, weak.frame.timestamp).board, []);
});

test('a hidden trait panel never initializes a board from stale payload traits', () => {
  const stale = { ...frame({ traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } }), traitPanelVisible: false };
  const state = updateRosterFromFrame(emptyRoster, stale, s19, stats);
  assert.equal(state.inferredBoard, null);
  assert.deepEqual(state.lastTraits, []);
  assert.deepEqual(getRosterUnits(state, state.frame.timestamp).board, []);
});

test('purchased identity does not make inferred placement permanent or override weak trait evidence', () => {
  const bought = update(firstBuy(), { offers: emptyOlaf, gold: 9, occupied: { 0: 1, 3: 1 } });
  const placement = { offers: emptyOlaf, gold: 9, occupied: { 3: 1 }, traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } };
  const placed = update(bought, placement);
  assert.equal(placed.trackedBoard[0].source, 'inferred');
  assert.deepEqual(getRosterUnits(placed, placed.frame.timestamp).board.map((unit) => unit.championId), [olaf]);
  const weakFrame = frame(placement);
  weakFrame.activeTraits = weakFrame.activeTraits.map((trait) => ({ ...trait, confidence: 0.4 }));
  const weak = updateRosterFromFrame(placed, weakFrame, s19, stats);
  assert.deepEqual(getRosterUnits(weak, weak.frame.timestamp).board, []);
  // Retain the historical record, but never offer it to live scoring as an automatic placement.
  assert.equal(weak.trackedBoard[0].championId, olaf);
  const weakMove = updateRosterFromFrame(bought, { ...weakFrame, timestamp: weakFrame.timestamp + 1 }, s19, stats);
  assert.deepEqual(weakMove.trackedBoard, []);
  const hidden = updateRosterFromFrame(placed, { ...frame(), timestamp: placed.frame.timestamp + 10_000 }, s19, stats);
  assert.deepEqual(getRosterUnits(hidden, hidden.frame.timestamp).board, []);
});

test('wall-clock expiry removes inferred board without requiring another captured frame', () => {
  const state = update(emptyRoster, { traits: { '重裝戰士': 1, '搖滾樂': 1, '殺五社': 1 } });
  assert.deepEqual(getRosterUnits(state, state.lastTraitsAt + 8_000).board.map((unit) => unit.championId), [olaf]);
  assert.deepEqual(getRosterUnits(state, state.lastTraitsAt + 8_001).board, []);
  assert.deepEqual(getRosterUnits(state, state.lastTraitsAt - 1).board, []);
  assert.deepEqual(state.inferredBoard.lockedCertainIds, [olaf]);
});

test('status card distinguishes inferred placement, unknown reserves, and previously read traits', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { MatchStatusCard } = loadSource('src/components/MatchStatusCard.tsx');
  const { emptyMatchReadings } = loadSource('src/lib/matchReadings.ts');
  const html = renderToStaticMarkup(React.createElement(MatchStatusCard, {
    readings: { ...emptyMatchReadings,
      hp: { value: 89, source: 'auto_recent', observedAt: Date.now() - 7000 },
      gold: { value: 62, source: 'auto_recent', observedAt: Date.now() - 7000 },
    }, goldPr: null, onRefresh() {},
    traits: [{ count: 4, name: '重裝戰士' }], itemsVisible: true, traitSource: 'auto_recent',
    board: '歐拉夫', boardSource: 'inferred', bench: '安妮★2 ＋1 未知', benchSource: 'auto',
  }));
  assert.match(html, /4 重裝戰士.*上次自動/);
  assert.match(html, /歐拉夫.*推論/);
  assert.match(html, /安妮★2 ＋1 未知.*自動/);
  assert.match(html, /立即更新/);
  assert.match(html, /62金 .*上次自動.*7 秒前/);
  assert.match(html, /HP 89 .*上次自動.*7 秒前/);
});
