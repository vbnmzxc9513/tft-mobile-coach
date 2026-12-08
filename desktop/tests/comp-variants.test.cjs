const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');

const {
  evaluateCompVariants,
  applyBuildOverrides,
  getCompVariantRules,
} = loadSource('shared/compVariants.ts');

const current = require('../../S19/current.json');
const catalog = require(`../../S19/${current.catalog}`);
const rules = require(`../../S19/${current.rules}`);
const compsDoc = require(`../../S19/${current.comps}`);
const itemNames = new Map(catalog.items.map((item) => [item.id, item.name]));

const classicalJhinComp = {
  id: 'cluster_430000',
  activationLevel: 8,
  units: [
    'DA_Galio19', 'DA_Jhin19', 'DA_KSante19', 'DA_Lucian19',
    'DA_Mel19', 'DA_Nasus19', 'DA_Smeech19', 'DA_Thresh19', 'DA_Vladimir19',
  ],
  builds: [
    {
      championId: 'DA_Thresh19',
      roleLabel: '核心主坦',
      itemIds: ['DA_Crownguard', 'DA_GargoyleStoneplate', 'DA_SpiritVisage'],
      items: ['皇冠守衛', '石像鬼磐核', '振奮盔甲'],
    },
    {
      championId: 'DA_Jhin19',
      roleLabel: '核心主C',
      itemIds: ['DA_InfinityEdge', 'DA_LastWhisper', 'DA_Mosher19_Emblem'],
      items: ['無盡之刃', '最後耳語', '殺戮者徽章'],
    },
    {
      championId: 'DA_Vladimir19',
      roleLabel: '副C／核心',
      itemIds: ['DA_BlueBuff', 'DA_Morellonomicon', 'DA_Mosher19_Emblem'],
      items: ['藍Buff', '黑魔禁書', '殺戮者徽章'],
    },
  ],
};

const illbeatsDravenComp = {
  id: 'cluster_430032',
  activationLevel: 7,
  units: [
    'DA_Braum19', 'DA_Draven19', 'DA_Illaoi19', 'DA_Kaisa19',
    'DA_Olaf19', 'DA_Swain19', 'DA_Vayne19', 'DA_Yuumi19',
  ],
  builds: [
    {
      championId: 'DA_Draven19',
      roleLabel: '核心主C',
      itemIds: ['DA_InfinityEdge', 'DA_SpearOfShojin', 'DA_StrikersFlail'],
      items: ['無盡之刃', '精進之矛', '打手連枷'],
    },
    {
      championId: 'DA_Braum19',
      roleLabel: '核心主坦',
      itemIds: ['DA_Crownguard', 'DA_GargoyleStoneplate', 'DA_WarmogsArmor'],
      items: ['皇冠守衛', '石像鬼磐核', '好戰者鎧甲'],
    },
    {
      championId: 'DA_Kaisa19',
      roleLabel: '副C／核心',
      itemIds: ['DA_GuinsoosRageblade', 'DA_IllBeats19_Emblem', 'DA_LastWhisper'],
      items: ['鬼索的狂暴之刃', 'ILLBEATS徽章', '最後耳語'],
    },
  ],
};

test('Classical Jhin standard vs 1x Slayer Emblem deduplicates double emblems and supports alternative holders', () => {
  // Structural match survives cluster ID reassignment.
  const reassigned = { ...classicalJhinComp, id: 'cluster_reassigned_999' };

  // 0 Slayer Emblems -> standard variant, neither Jhin nor Vladimir asks for Slayer Emblem.
  const standard = evaluateCompVariants(19, reassigned, {}, rules);
  assert.equal(standard.matchedFamilyId, 'set19.classical-jhin');
  assert.equal(standard.activeVariant?.strategy_id, 'set19.classical-jhin.standard');
  assert.equal(standard.blocked, false);
  assert.equal(standard.scoreDelta, 0);
  const standardBuilds = applyBuildOverrides(reassigned.builds, standard.buildOverrides, itemNames);
  const jhinStd = standardBuilds.find((b) => b.championId === 'DA_Jhin19');
  const vladStd = standardBuilds.find((b) => b.championId === 'DA_Vladimir19');
  assert.deepEqual(jhinStd.itemIds, ['DA_InfinityEdge', 'DA_LastWhisper', 'DA_Deathblade']);
  assert.deepEqual(vladStd.itemIds, ['DA_BlueBuff', 'DA_Morellonomicon', 'DA_VoidStaff']);
  assert.ok(!jhinStd.items.includes('殺戮者徽章') && !vladStd.items.includes('殺戮者徽章'));

  // 1 Slayer Emblem (unassigned holder) -> Jhin keeps emblem by default, Vladimir swaps to Void Staff.
  const oneUnassigned = evaluateCompVariants(19, reassigned, {
    emblems: [{ itemId: 'DA_Mosher19_Emblem', category: 'emblem', count: 1, holderIds: [] }],
  }, rules);
  assert.equal(oneUnassigned.activeVariant?.strategy_id, 'set19.classical-jhin.slayer-emblem');
  assert.equal(oneUnassigned.scoreDelta, 7);
  assert.equal(oneUnassigned.blocked, false);
  const unassignedBuilds = applyBuildOverrides(reassigned.builds, oneUnassigned.buildOverrides, itemNames);
  assert.deepEqual(
    unassignedBuilds.find((b) => b.championId === 'DA_Jhin19').itemIds,
    ['DA_InfinityEdge', 'DA_LastWhisper', 'DA_Mosher19_Emblem'],
  );
  assert.deepEqual(
    unassignedBuilds.find((b) => b.championId === 'DA_Vladimir19').itemIds,
    ['DA_BlueBuff', 'DA_Morellonomicon', 'DA_VoidStaff'],
  );

  // 1 Slayer Emblem assigned to Vladimir -> Vladimir keeps emblem, Jhin swaps to Deathblade (+2 holder bonus).
  const oneOnVlad = evaluateCompVariants(19, reassigned, {
    emblems: [{ itemId: 'DA_Mosher19_Emblem', category: 'emblem', count: 1, holderIds: ['DA_Vladimir19'] }],
  }, rules);
  assert.equal(oneOnVlad.activeVariant?.strategy_id, 'set19.classical-jhin.slayer-emblem');
  assert.equal(oneOnVlad.scoreDelta, 9);
  assert.equal(oneOnVlad.matchedConditions[0].holderMatched, true);
  const vladHolderBuilds = applyBuildOverrides(reassigned.builds, oneOnVlad.buildOverrides, itemNames);
  assert.deepEqual(
    vladHolderBuilds.find((b) => b.championId === 'DA_Jhin19').itemIds,
    ['DA_InfinityEdge', 'DA_LastWhisper', 'DA_Deathblade'],
  );
  assert.deepEqual(
    vladHolderBuilds.find((b) => b.championId === 'DA_Vladimir19').itemIds,
    ['DA_BlueBuff', 'DA_Morellonomicon', 'DA_Mosher19_Emblem'],
  );

  // 2 Slayer Emblems -> effectiveCount capped at max_useful_count (1), no extra score bonus.
  const twoEmblems = evaluateCompVariants(19, reassigned, {
    emblems: [{ itemId: 'DA_Mosher19_Emblem', category: 'emblem', count: 2, holderIds: ['DA_Jhin19'] }],
  }, rules);
  assert.equal(twoEmblems.matchedConditions[0].effectiveCount, 1);
  assert.equal(twoEmblems.scoreDelta, 9);

  // Curated guide (classical_mel_jhin) also matches by guide_ids.
  const guide = compsDoc.comps.find((c) => c.id === 'classical_mel_jhin');
  const guideEval = evaluateCompVariants(19, guide, {
    emblems: [{ itemId: 'DA_Mosher19_Emblem', category: 'emblem', count: 1, holderIds: ['DA_Jhin19'] }],
  }, rules);
  assert.equal(guideEval.matchedFamilyId, 'set19.classical-jhin');
  assert.equal(guideEval.activeVariant?.strategy_id, 'set19.classical-jhin.slayer-emblem');
  assert.equal(guideEval.scoreDelta, 9);
});

test('IllBeats Draven differentiates Standard, Gold Collector, and IllBeats Emblem with distinct bonuses and build overrides', () => {
  const std = evaluateCompVariants(19, illbeatsDravenComp, {}, rules);
  assert.equal(std.activeVariant?.strategy_id, 'set19.illbeats-draven.standard');
  assert.equal(std.blocked, false);
  assert.equal(std.scoreDelta, 0);
  const stdBuilds = applyBuildOverrides(illbeatsDravenComp.builds, std.buildOverrides, itemNames);
  assert.deepEqual(
    stdBuilds.find((b) => b.championId === 'DA_Kaisa19').itemIds,
    ['DA_GuinsoosRageblade', 'DA_RedBuff', 'DA_LastWhisper'],
  );

  const goldUnassigned = evaluateCompVariants(19, illbeatsDravenComp, {
    artifacts: [{ itemId: 'DA_Artifact_GoldCollector', category: 'artifact', count: 1, holderIds: [] }],
  }, rules);
  assert.equal(goldUnassigned.activeVariant?.strategy_id, 'set19.illbeats-draven.gold-collector');
  assert.equal(goldUnassigned.scoreDelta, 6);
  const goldBuilds = applyBuildOverrides(illbeatsDravenComp.builds, goldUnassigned.buildOverrides, itemNames);
  assert.deepEqual(
    goldBuilds.find((b) => b.championId === 'DA_Draven19').itemIds,
    ['DA_InfinityEdge', 'DA_SpearOfShojin', 'DA_Artifact_GoldCollector'],
  );
  assert.deepEqual(
    goldBuilds.find((b) => b.championId === 'DA_Kaisa19').itemIds,
    ['DA_GuinsoosRageblade', 'DA_RedBuff', 'DA_LastWhisper'],
  );

  const goldOnDraven = evaluateCompVariants(19, illbeatsDravenComp, {
    artifacts: [{ itemId: 'DA_Artifact_GoldCollector', category: 'artifact', count: 1, holderIds: ['DA_Draven19'] }],
  }, rules);
  assert.equal(goldOnDraven.scoreDelta, 8);

  const emblemUnassigned = evaluateCompVariants(19, illbeatsDravenComp, {
    emblems: [{ itemId: 'DA_IllBeats19_Emblem', category: 'emblem', count: 1, holderIds: [] }],
  }, rules);
  assert.equal(emblemUnassigned.activeVariant?.strategy_id, 'set19.illbeats-draven.illbeats-emblem');
  assert.equal(emblemUnassigned.scoreDelta, 9);
  const emblemBuilds = applyBuildOverrides(illbeatsDravenComp.builds, emblemUnassigned.buildOverrides, itemNames);
  assert.deepEqual(
    emblemBuilds.find((b) => b.championId === 'DA_Kaisa19').itemIds,
    ['DA_GuinsoosRageblade', 'DA_IllBeats19_Emblem', 'DA_LastWhisper'],
  );

  const emblemOnKaisa = evaluateCompVariants(19, illbeatsDravenComp, {
    emblems: [{ itemId: 'DA_IllBeats19_Emblem', category: 'emblem', count: 1, holderIds: ['DA_Kaisa19'] }],
  }, rules);
  assert.equal(emblemOnKaisa.scoreDelta, 11);

  // Distinct score ladder: Standard (0) < Gold Collector (6/8) < IllBeats Emblem (9/11) < Both (19).
  assert.ok(std.scoreDelta < goldUnassigned.scoreDelta);
  assert.ok(goldUnassigned.scoreDelta < goldOnDraven.scoreDelta);
  assert.ok(goldOnDraven.scoreDelta < emblemUnassigned.scoreDelta);
  assert.ok(emblemUnassigned.scoreDelta < emblemOnKaisa.scoreDelta);

  // Holding IllBeats Emblem on Vayne deduplicates Kai'Sa back to Red Buff.
  const emblemOnVayne = evaluateCompVariants(19, illbeatsDravenComp, {
    emblems: [{ itemId: 'DA_IllBeats19_Emblem', category: 'emblem', count: 1, holderIds: ['DA_Vayne19'] }],
  }, rules);
  assert.equal(emblemOnVayne.scoreDelta, 11);
  const vayneHolderBuilds = applyBuildOverrides(illbeatsDravenComp.builds, emblemOnVayne.buildOverrides, itemNames);
  assert.deepEqual(
    vayneHolderBuilds.find((b) => b.championId === 'DA_Kaisa19').itemIds,
    ['DA_GuinsoosRageblade', 'DA_RedBuff', 'DA_LastWhisper'],
  );

  // Owning both Gold Collector (Draven) + IllBeats Emblem (Kai'Sa) stacks both enhancements cleanly.
  const both = evaluateCompVariants(19, illbeatsDravenComp, {
    artifacts: [{ itemId: 'DA_Artifact_GoldCollector', category: 'artifact', count: 1, holderIds: ['DA_Draven19'] }],
    emblems: [{ itemId: 'DA_IllBeats19_Emblem', category: 'emblem', count: 1, holderIds: ['DA_Kaisa19'] }],
  }, rules);
  assert.equal(both.activeVariant?.strategy_id, 'set19.illbeats-draven.illbeats-emblem');
  assert.equal(both.activeVariants.length, 2);
  assert.equal(both.scoreDelta, 19);
  const bothBuilds = applyBuildOverrides(illbeatsDravenComp.builds, both.buildOverrides, itemNames);
  assert.ok(bothBuilds.find((b) => b.championId === 'DA_Draven19').itemIds.includes('DA_Artifact_GoldCollector'));
  assert.ok(bothBuilds.find((b) => b.championId === 'DA_Kaisa19').itemIds.includes('DA_IllBeats19_Emblem'));
});

test('Set-agnostic comp_variants rules handle required, exclusive, encounter, augment, and unlock conditions', () => {
  const set20Rules = {
    set: 20,
    comp_variants: [
      {
        strategy_id: 'set20.portal.emblem-only',
        family_id: 'set20.portal',
        variant_type: 'opener',
        label_zh_tw: 'S20 傳送門開局限定',
        source: 'test-fixture',
        applicable_patch: '20.1',
        matcher: {
          activation_levels: [8],
          required_unit_ids: ['TFT20_Ryze'],
          excluded_unit_ids: ['TFT20_Forbidden'],
        },
        conditions: {
          required: [
            { kind: 'encounter', id: 'TFT20_Enc_Portal', score_bonus: 5, reason_zh_tw: '需傳送門奇遇開局' },
            { kind: 'unlock', id: 'TFT20_Ryze', score_bonus: 3, reason_zh_tw: '需先解鎖雷茲' },
          ],
          exclusive: [
            { kind: 'augment', id: 'TFT20_Aug_NoPortal', reason_zh_tw: '與禁門增幅互斥' },
          ],
        },
      },
    ],
  };
  const comp = { id: 'cluster_s20', activationLevel: 8, units: ['TFT20_Ryze'], builds: [] };

  // Wrong set ignores rules.
  assert.deepEqual(getCompVariantRules(set20Rules, 19), []);
  assert.equal(evaluateCompVariants(19, comp, {}, set20Rules).matchedFamilyId, null);

  // Missing required encounter & unlock -> blocked (no standard fallback).
  const missing = evaluateCompVariants(20, comp, {}, set20Rules);
  assert.equal(missing.blocked, true);
  assert.equal(missing.activeVariant, null);
  assert.equal(missing.blockReasons.length, 2);

  // Both satisfied -> active with combined score bonus.
  const active = evaluateCompVariants(20, comp, {
    openingEncounterId: 'TFT20_Enc_Portal',
    unlockedChampionIds: ['TFT20_Ryze'],
  }, set20Rules);
  assert.equal(active.blocked, false);
  assert.equal(active.activeVariant?.strategy_id, 'set20.portal.emblem-only');
  assert.equal(active.scoreDelta, 8);

  // Exclusive augment selected -> blocked.
  const excluded = evaluateCompVariants(20, comp, {
    openingEncounterId: 'TFT20_Enc_Portal',
    unlockedChampionIds: ['TFT20_Ryze'],
    augmentChoices: { TFT20_Aug_NoPortal: 'selected' },
  }, set20Rules);
  assert.equal(excluded.blocked, true);
  assert.deepEqual(excluded.blockReasons, ['與禁門增幅互斥']);

  // Excluded unit prevents matcher match altogether.
  const withExcludedUnit = evaluateCompVariants(20, { ...comp, units: ['TFT20_Ryze', 'TFT20_Forbidden'] }, {}, set20Rules);
  assert.equal(withExcludedUnit.matchedFamilyId, null);
});
