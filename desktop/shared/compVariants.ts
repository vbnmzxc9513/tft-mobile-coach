import type { CompStrategy } from './compStrategy';

export type VariantType = 'standard' | 'emblem' | 'artifact' | 'opener';
export type ConditionKind = 'emblem' | 'artifact' | 'augment' | 'encounter' | 'unlock';

export interface ConditionClause {
  kind: ConditionKind;
  id: string;
  min_count?: number;
  max_useful_count?: number;
  recommended_holder_ids?: string[];
  score_bonus?: number;
  holder_match_bonus?: number;
  reason_zh_tw: string;
}

export interface AlternativeNote {
  label_zh_tw: string;
  item_ids?: string[];
  holder_ids?: string[];
  reason_zh_tw: string;
}

export interface BuildOverride {
  champion_id: string;
  replace_item_id: string;
  with_item_id: string;
  when_owned_lt?: number;
  when_has_item_id?: string;
  when_not_assigned_holder_of?: string;
  reason_zh_tw?: string;
}

export interface CompVariantMatcher {
  activation_levels?: number[];
  required_unit_ids?: string[];
  excluded_unit_ids?: string[];
  main_carry_ids?: string[];
  guide_ids?: string[];
}

export interface CompVariantConditions {
  required?: ConditionClause[];
  preferred?: ConditionClause[];
  alternatives?: AlternativeNote[];
  exclusive?: ConditionClause[];
}

export interface CompVariantRule {
  strategy_id: string;
  family_id: string;
  variant_type: VariantType;
  label_zh_tw: string;
  source: string;
  applicable_patch: string;
  matcher: CompVariantMatcher;
  conditions: CompVariantConditions;
  build_overrides?: BuildOverride[];
}

export interface CompVariantRulesSource {
  set?: number;
  comp_variants?: readonly CompVariantRule[];
}

export type CompVariantRulesInput =
  | CompVariantRulesSource
  | readonly CompVariantRule[]
  | null
  | undefined;

export interface SpecialEquipmentEntry {
  itemId: string;
  category: 'emblem' | 'artifact';
  count: number;
  holderIds: string[];
}

export interface MatchSpecialContext {
  emblems?: readonly SpecialEquipmentEntry[];
  artifacts?: readonly SpecialEquipmentEntry[];
  equippedItemIds?: readonly string[];
  selectedAugmentIds?: readonly string[];
  augmentChoices?: Readonly<Partial<Record<string, 'selected' | 'missing'>>>;
  openingEncounterId?: string | null;
  unlockedChampionIds?: readonly string[];
}

export interface VariantTargetBuild {
  championId: string;
  roleLabel?: string;
  itemIds?: string[];
  items?: string[];
}

export interface VariantTargetComp {
  id: string;
  activationLevel?: number;
  units?: readonly string[];
  core_units?: readonly string[];
  builds?: readonly VariantTargetBuild[];
  carries?: ReadonlyArray<{ champion_id: string }>;
  tanks?: ReadonlyArray<{ champion_id: string }>;
  strategy?: Pick<CompStrategy, 'mainCarryId'>;
}

export interface MatchedConditionResult {
  clause: ConditionClause;
  ownedCount: number;
  effectiveCount: number;
  assignedHolders: string[];
  holderMatched: boolean;
  bonus: number;
}

export interface ResolvedBuildOverride {
  champion_id: string;
  replace_item_id: string;
  with_item_id: string;
  reason_zh_tw?: string;
}

export interface CompVariantEvaluation {
  matchedFamilyId: string | null;
  activeVariant: CompVariantRule | null;
  activeVariants: CompVariantRule[];
  matchedRules: CompVariantRule[];
  blocked: boolean;
  blockReasons: string[];
  scoreDelta: number;
  fitReasons: string[];
  alternativeNotes: AlternativeNote[];
  recommendedHolders: Record<string, string[]>;
  buildOverrides: ResolvedBuildOverride[];
  standardFallbackLabel: string | null;
  matchedConditions: MatchedConditionResult[];
}

interface NormalizedSpecialState {
  itemCounts: Map<string, number>;
  itemHolders: Map<string, string[]>;
  selectedAugments: Set<string>;
  openingEncounterId: string | null;
  unlockedChampions: Set<string>;
}

const EMPTY_EVALUATION: CompVariantEvaluation = {
  matchedFamilyId: null,
  activeVariant: null,
  activeVariants: [],
  matchedRules: [],
  blocked: false,
  blockReasons: [],
  scoreDelta: 0,
  fitReasons: [],
  alternativeNotes: [],
  recommendedHolders: {},
  buildOverrides: [],
  standardFallbackLabel: null,
  matchedConditions: [],
};

export function getCompVariantRules(
  rules?: CompVariantRulesInput,
  set?: number,
): readonly CompVariantRule[] {
  if (!rules) return [];
  if (Array.isArray(rules)) return rules;
  const source = rules as CompVariantRulesSource;
  if (typeof set === 'number' && source.set !== set) {
    return [];
  }
  return Array.isArray(source.comp_variants) ? source.comp_variants : [];
}

function getCompUnitSet(comp: VariantTargetComp): Set<string> {
  const units = new Set<string>();
  for (const id of comp.units ?? []) units.add(id);
  for (const id of comp.core_units ?? []) units.add(id);
  for (const build of comp.builds ?? []) units.add(build.championId);
  for (const carry of comp.carries ?? []) units.add(carry.champion_id);
  for (const tank of comp.tanks ?? []) units.add(tank.champion_id);
  return units;
}

function getCompMainCarryIds(comp: VariantTargetComp): Set<string> {
  const carries = new Set<string>();
  if (comp.strategy?.mainCarryId) {
    carries.add(comp.strategy.mainCarryId);
  }
  if (comp.carries?.length) {
    for (const carry of comp.carries) carries.add(carry.champion_id);
  }
  if (carries.size === 0 && comp.builds?.length) {
    const primary = comp.builds.find((b) => b.roleLabel === '核心主C')
      ?? comp.builds.find((b) => !b.roleLabel?.includes('坦'))
      ?? comp.builds[0];
    if (primary) carries.add(primary.championId);
  }
  return carries;
}

export function matchesCompVariantRule(
  comp: VariantTargetComp | null | undefined,
  rule: CompVariantRule,
): boolean {
  if (!comp) return false;
  const matcher = rule.matcher;
  if (!matcher) return false;

  const units = getCompUnitSet(comp);
  if (matcher.excluded_unit_ids?.some((id) => units.has(id))) {
    return false;
  }

  const guideMatch = Boolean(matcher.guide_ids?.length && matcher.guide_ids.includes(comp.id));
  if (guideMatch) {
    return true;
  }

  const hasStructuralCriteria = Boolean(
    matcher.activation_levels?.length
    || matcher.required_unit_ids?.length
    || matcher.main_carry_ids?.length,
  );
  if (!hasStructuralCriteria) {
    return false;
  }

  if (matcher.activation_levels?.length) {
    if (typeof comp.activationLevel !== 'number' || !matcher.activation_levels.includes(comp.activationLevel)) {
      return false;
    }
  }

  if (matcher.required_unit_ids?.length) {
    for (const unitId of matcher.required_unit_ids) {
      if (!units.has(unitId)) return false;
    }
  }

  if (matcher.main_carry_ids?.length) {
    const mainCarries = getCompMainCarryIds(comp);
    if (!matcher.main_carry_ids.some((id) => mainCarries.has(id))) {
      return false;
    }
  }

  return true;
}

function normalizeMatchContext(context?: MatchSpecialContext | null): NormalizedSpecialState {
  const itemCounts = new Map<string, number>();
  const itemHolders = new Map<string, string[]>();

  const registerEquipment = (entries?: readonly SpecialEquipmentEntry[]) => {
    for (const entry of entries ?? []) {
      if (!entry?.itemId) continue;
      const count = Math.max(0, Math.floor(entry.count || 0));
      if (count > 0) {
        itemCounts.set(entry.itemId, (itemCounts.get(entry.itemId) ?? 0) + count);
      }
      if (entry.holderIds?.length) {
        const existing = itemHolders.get(entry.itemId) ?? [];
        itemHolders.set(entry.itemId, [...new Set([...existing, ...entry.holderIds.filter(Boolean)])]);
      }
    }
  };

  registerEquipment(context?.emblems);
  registerEquipment(context?.artifacts);

  if (context?.equippedItemIds?.length) {
    const detectedCounts = new Map<string, number>();
    for (const id of context.equippedItemIds) {
      if (!id) continue;
      detectedCounts.set(id, (detectedCounts.get(id) ?? 0) + 1);
    }
    for (const [id, count] of detectedCounts.entries()) {
      itemCounts.set(id, Math.max(itemCounts.get(id) ?? 0, count));
    }
  }

  const selectedAugments = new Set<string>();
  for (const id of context?.selectedAugmentIds ?? []) {
    if (id) selectedAugments.add(id);
  }
  for (const [id, choice] of Object.entries(context?.augmentChoices ?? {})) {
    if (choice === 'selected') selectedAugments.add(id);
  }

  const unlockedChampions = new Set<string>();
  for (const id of context?.unlockedChampionIds ?? []) {
    if (id) unlockedChampions.add(id);
  }

  return {
    itemCounts,
    itemHolders,
    selectedAugments,
    openingEncounterId: context?.openingEncounterId || null,
    unlockedChampions,
  };
}

function getOwnedCountForClause(clause: ConditionClause, state: NormalizedSpecialState): number {
  switch (clause.kind) {
    case 'emblem':
    case 'artifact':
      return state.itemCounts.get(clause.id) ?? 0;
    case 'augment':
      return state.selectedAugments.has(clause.id) ? 1 : 0;
    case 'encounter':
      return state.openingEncounterId === clause.id ? 1 : 0;
    case 'unlock':
      return state.unlockedChampions.has(clause.id) ? 1 : 0;
    default:
      return 0;
  }
}

function evaluateClause(
  clause: ConditionClause,
  state: NormalizedSpecialState,
): { satisfied: boolean; result: MatchedConditionResult } {
  const ownedCount = getOwnedCountForClause(clause, state);
  const minRequired = Math.max(1, clause.min_count ?? 1);
  const satisfied = ownedCount >= minRequired;
  const effectiveCount = clause.max_useful_count != null
    ? Math.min(ownedCount, clause.max_useful_count)
    : ownedCount;
  const assignedHolders = (clause.kind === 'emblem' || clause.kind === 'artifact')
    ? (state.itemHolders.get(clause.id) ?? [])
    : [];
  const recommended = clause.recommended_holder_ids ?? [];
  const holderMatched = satisfied
    && recommended.length > 0
    && assignedHolders.some((holderId) => recommended.includes(holderId));
  const bonus = satisfied
    ? (clause.score_bonus ?? 0) + (holderMatched ? (clause.holder_match_bonus ?? 0) : 0)
    : 0;

  return {
    satisfied,
    result: {
      clause,
      ownedCount,
      effectiveCount,
      assignedHolders,
      holderMatched,
      bonus,
    },
  };
}

interface RuleEvalDetail {
  rule: CompVariantRule;
  eligible: boolean;
  active: boolean;
  exclusiveHit: boolean;
  blockReasons: string[];
  matchedConditions: MatchedConditionResult[];
  bonus: number;
}

function evaluateSingleRule(rule: CompVariantRule, state: NormalizedSpecialState): RuleEvalDetail {
  const exclusiveClauses = rule.conditions.exclusive ?? [];
  const requiredClauses = rule.conditions.required ?? [];
  const preferredClauses = rule.conditions.preferred ?? [];

  const blockReasons: string[] = [];
  let exclusiveHit = false;
  for (const clause of exclusiveClauses) {
    if (evaluateClause(clause, state).satisfied) {
      exclusiveHit = true;
      blockReasons.push(clause.reason_zh_tw);
    }
  }

  const matchedConditions: MatchedConditionResult[] = [];
  let requiredAllMet = true;
  for (const clause of requiredClauses) {
    const ev = evaluateClause(clause, state);
    if (ev.satisfied) {
      matchedConditions.push(ev.result);
    } else {
      requiredAllMet = false;
      blockReasons.push(clause.reason_zh_tw);
    }
  }

  let preferredHitCount = 0;
  for (const clause of preferredClauses) {
    const ev = evaluateClause(clause, state);
    if (ev.satisfied) {
      preferredHitCount += 1;
      matchedConditions.push(ev.result);
    }
  }

  const eligible = !exclusiveHit && requiredAllMet;
  const active = eligible && (
    rule.variant_type === 'standard'
      ? true
      : preferredClauses.length > 0
        ? preferredHitCount > 0
        : requiredClauses.length > 0
  );
  const bonus = matchedConditions.reduce((sum, entry) => sum + entry.bonus, 0);

  return {
    rule,
    eligible,
    active,
    exclusiveHit,
    blockReasons,
    matchedConditions,
    bonus,
  };
}

function resolveOverridesForRule(
  rule: CompVariantRule,
  comp: VariantTargetComp,
  state: NormalizedSpecialState,
  recommendedHoldersByItem: Map<string, string[]>,
): ResolvedBuildOverride[] {
  const out: ResolvedBuildOverride[] = [];
  const buildUnitIds = new Set((comp.builds ?? []).map((b) => b.championId));

  for (const ov of rule.build_overrides ?? []) {
    if (ov.when_owned_lt != null) {
      const owned = state.itemCounts.get(ov.replace_item_id) ?? 0;
      if (owned >= ov.when_owned_lt) continue;
    }
    if (ov.when_has_item_id) {
      const owned = state.itemCounts.get(ov.when_has_item_id) ?? 0;
      if (owned < 1) continue;
    }
    if (ov.when_not_assigned_holder_of) {
      const itemId = ov.when_not_assigned_holder_of;
      const assigned = state.itemHolders.get(itemId) ?? [];
      if (assigned.length > 0) {
        if (assigned.includes(ov.champion_id)) continue;
      } else {
        const recHolders = recommendedHoldersByItem.get(itemId) ?? [];
        const defaultKeeper = recHolders.find((id) => buildUnitIds.has(id)) ?? recHolders[0];
        if (defaultKeeper && ov.champion_id === defaultKeeper) continue;
      }
    }
    out.push({
      champion_id: ov.champion_id,
      replace_item_id: ov.replace_item_id,
      with_item_id: ov.with_item_id,
      reason_zh_tw: ov.reason_zh_tw,
    });
  }
  return out;
}

export function evaluateCompVariants(
  set: number | undefined,
  comp: VariantTargetComp | null | undefined,
  matchContext: MatchSpecialContext | null | undefined,
  rules?: CompVariantRulesInput,
): CompVariantEvaluation {
  if (!comp) return { ...EMPTY_EVALUATION };
  const allRules = getCompVariantRules(rules, set);
  const matched = allRules.filter((rule) => matchesCompVariantRule(comp, rule));
  if (matched.length === 0) return { ...EMPTY_EVALUATION };

  const primaryFamilyId = matched[0].family_id;
  const familyRules = matched.filter((rule) => rule.family_id === primaryFamilyId);
  const state = normalizeMatchContext(matchContext);

  const details = familyRules.map((rule) => evaluateSingleRule(rule, state));
  const standardDetail = details.find((d) => d.rule.variant_type === 'standard') ?? null;
  const nonStandardActive = details
    .filter((d) => d.rule.variant_type !== 'standard' && d.active)
    .sort((a, b) => b.bonus - a.bonus);

  const recommendedHoldersByItem = new Map<string, string[]>();
  for (const rule of familyRules) {
    for (const clause of [...(rule.conditions.required ?? []), ...(rule.conditions.preferred ?? [])]) {
      if (clause.recommended_holder_ids?.length) {
        const prev = recommendedHoldersByItem.get(clause.id) ?? [];
        recommendedHoldersByItem.set(clause.id, [...new Set([...prev, ...clause.recommended_holder_ids])]);
      }
    }
  }

  const recommendedHolders: Record<string, string[]> = {};
  for (const [itemId, holders] of recommendedHoldersByItem.entries()) {
    recommendedHolders[itemId] = holders;
  }

  const mergeOverrides = (rulesToApply: CompVariantRule[]): ResolvedBuildOverride[] => {
    const seenKeys = new Set<string>();
    const resolved: ResolvedBuildOverride[] = [];
    for (const rule of rulesToApply) {
      for (const ov of resolveOverridesForRule(rule, comp, state, recommendedHoldersByItem)) {
        const key = `${ov.champion_id}:${ov.replace_item_id}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        resolved.push(ov);
      }
    }
    return resolved;
  };

  if (nonStandardActive.length > 0) {
    const seenClauseKeys = new Set<string>();
    const matchedConditions: MatchedConditionResult[] = [];
    let scoreDelta = 0;
    const fitReasons: string[] = [];
    const alternativeNotes: AlternativeNote[] = [];

    for (const detail of nonStandardActive) {
      for (const cond of detail.matchedConditions) {
        const clauseKey = `${cond.clause.kind}:${cond.clause.id}`;
        if (seenClauseKeys.has(clauseKey)) continue;
        seenClauseKeys.add(clauseKey);
        matchedConditions.push(cond);
        scoreDelta += cond.bonus;
        if (!fitReasons.includes(cond.clause.reason_zh_tw)) {
          fitReasons.push(cond.clause.reason_zh_tw);
        }
      }
      for (const alt of detail.rule.conditions.alternatives ?? []) {
        alternativeNotes.push(alt);
      }
    }

    const overrideSources = [
      ...nonStandardActive.map((d) => d.rule),
      ...(standardDetail ? [standardDetail.rule] : []),
    ];

    return {
      matchedFamilyId: primaryFamilyId,
      activeVariant: nonStandardActive[0].rule,
      activeVariants: nonStandardActive.map((d) => d.rule),
      matchedRules: familyRules,
      blocked: false,
      blockReasons: [],
      scoreDelta,
      fitReasons,
      alternativeNotes: alternativeNotes.length > 0
        ? alternativeNotes
        : [...(standardDetail?.rule.conditions.alternatives ?? [])],
      recommendedHolders,
      buildOverrides: mergeOverrides(overrideSources),
      standardFallbackLabel: standardDetail?.rule.label_zh_tw ?? null,
      matchedConditions,
    };
  }

  if (standardDetail && standardDetail.eligible) {
    const fitReasons = standardDetail.matchedConditions.map((c) => c.clause.reason_zh_tw);
    return {
      matchedFamilyId: primaryFamilyId,
      activeVariant: standardDetail.rule,
      activeVariants: [standardDetail.rule],
      matchedRules: familyRules,
      blocked: false,
      blockReasons: [],
      scoreDelta: standardDetail.bonus,
      fitReasons,
      alternativeNotes: [...(standardDetail.rule.conditions.alternatives ?? [])],
      recommendedHolders,
      buildOverrides: mergeOverrides([standardDetail.rule]),
      standardFallbackLabel: standardDetail.rule.label_zh_tw,
      matchedConditions: standardDetail.matchedConditions,
    };
  }

  const blockReasons = [...new Set(details.flatMap((d) => d.blockReasons))];
  return {
    matchedFamilyId: primaryFamilyId,
    activeVariant: null,
    activeVariants: [],
    matchedRules: familyRules,
    blocked: true,
    blockReasons,
    scoreDelta: 0,
    fitReasons: [],
    alternativeNotes: [...(standardDetail?.rule.conditions.alternatives ?? [])],
    recommendedHolders,
    buildOverrides: [],
    standardFallbackLabel: standardDetail?.rule.label_zh_tw ?? null,
    matchedConditions: [],
  };
}

export function applyBuildOverrides<T extends VariantTargetBuild>(
  builds: readonly T[],
  overrides: readonly ResolvedBuildOverride[],
  itemNames?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): T[] {
  if (!overrides.length) return [...builds];

  const resolveItemName = (itemId: string): string => {
    if (!itemNames) return itemId;
    if (itemNames instanceof Map) return itemNames.get(itemId) ?? itemId;
    return (itemNames as Record<string, string>)[itemId] ?? itemId;
  };

  return builds.map((build) => {
    const matching = overrides.filter((ov) => ov.champion_id === build.championId);
    if (!matching.length || !build.itemIds?.length) return build;

    const nextItemIds = [...build.itemIds];
    let changed = false;
    for (const ov of matching) {
      const idx = nextItemIds.indexOf(ov.replace_item_id);
      if (idx === -1) continue;
      nextItemIds[idx] = ov.with_item_id;
      changed = true;
    }
    if (!changed) return build;

    const nextBuild: T = { ...build, itemIds: nextItemIds };
    if (Array.isArray(build.items)) {
      nextBuild.items = nextItemIds.map((id, idx) => {
        if (id === build.itemIds?.[idx] && build.items?.[idx]) {
          return build.items[idx];
        }
        return resolveItemName(id);
      });
    }
    return nextBuild;
  });
}
