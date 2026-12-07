export interface ActivationHowToPlay {
  early: string;
  spike: string;
  late: string;
  missed: string;
}

export interface ActivationProfileRule {
  activation_level: number;
  max_viable_level: number;
  label: string;
  stage: string;
  how_to_play: ActivationHowToPlay;
}

export interface ActivationProfile {
  activationLevel: number;
  maxViableLevel: number;
  activationLabel: string;
  activationStage: string;
  howToPlay: ActivationHowToPlay;
}

export interface RuleTextRules {
  patch?: string;
  experience?: { xp_to_next_level?: Record<string, number> };
  shop?: {
    cost_order?: number[];
    slot_odds_percent_by_level?: Record<string, number[]>;
  };
  activation_profiles?: Record<string, ActivationProfileRule>;
}

interface CompRuleText {
  activationLevel: number;
  howToPlay?: Record<'early' | 'spike' | 'late' | 'missed', string>;
}

export function formatLevelUpXp(rules: RuleTextRules, targetLevel: number): string {
  const xp = rules.experience?.xp_to_next_level?.[targetLevel - 1];
  return Number.isFinite(xp) ? `${xp} XP` : '未提供經驗值';
}

export function readShopSlotOdds(rules: RuleTextRules, level: number, cost: number): number | undefined {
  const costIndex = rules.shop?.cost_order?.indexOf(cost) ?? cost - 1;
  const odds = rules.shop?.slot_odds_percent_by_level?.[level]?.[costIndex];
  return Number.isFinite(odds) ? odds : undefined;
}

export function formatRerollOdds(rules: RuleTextRules, level: number, cost: number): string {
  const odds = readShopSlotOdds(rules, level, cost);
  if (odds === undefined) return `${cost} 費商店機率未提供，確認可刷出後再`;
  if (odds === 0) return `${cost} 費商店機率為 0%，可刷出時再`;
  return `${odds}% 機率出 ${cost} 費，`;
}

function formatActivationTemplate(
  template: string,
  rules: RuleTextRules,
  activationLevel: number,
): string {
  const xpTo8 = formatLevelUpXp(rules, 8);
  const rerollOdds = activationLevel >= 5 && activationLevel <= 7
    ? formatRerollOdds(rules, activationLevel, activationLevel - 4)
    : '';
  const patch = rules.patch || '';
  const patchPrefix = patch ? `${patch} ` : '';
  return template
    .replaceAll('{xp_to_8}', xpTo8)
    .replaceAll('{reroll_odds}', rerollOdds)
    .replaceAll('{patch_prefix}', patchPrefix)
    .replaceAll('{patch}', patch);
}

export function inferActivationProfile(levelling: string, rules: RuleTextRules): ActivationProfile {
  const lv = (levelling || '').trim().toLowerCase();
  const key = (['5', '6', '7', '9'] as const).find((candidate) => lv.includes(candidate)) ?? '8';
  const profile = rules.activation_profiles?.[key] ?? rules.activation_profiles?.['8'];

  if (profile) {
    const level = profile.activation_level;
    return {
      activationLevel: level,
      maxViableLevel: profile.max_viable_level,
      activationLabel: profile.label,
      activationStage: profile.stage,
      howToPlay: {
        early: formatActivationTemplate(profile.how_to_play.early, rules, level),
        spike: formatActivationTemplate(profile.how_to_play.spike, rules, level),
        late: formatActivationTemplate(profile.how_to_play.late, rules, level),
        missed: formatActivationTemplate(profile.how_to_play.missed, rules, level),
      },
    };
  }

  // Fallback for older data packs predating rules.activation_profiles.
  const level = Number(key);
  const rerollCost = level >= 5 && level <= 7 ? level - 4 : null;
  const patchPrefix = rules.patch ? `${rules.patch} ` : '';
  return {
    activationLevel: level,
    maxViableLevel: level,
    activationLabel: `${level}等啟動`,
    activationStage: level <= 5 ? '階段 2～3-1' : level === 6 ? '階段 3-2' : level === 7 ? '階段 3-5～4-1' : level === 9 ? '階段 4-7～5-1' : '階段 4-1～4-2',
    howToPlay: {
      early: level === 8
        ? `2～3 階段保血存錢；記得 ${patchPrefix}升 8 需要 ${formatLevelUpXp(rules, 8)}，4-2 至少預留 30+ 金刷牌。`
        : `依節奏存錢保血，目標於 ${level} 等啟動。`,
      spike: rerollCost
        ? `現在正是 ${level} 等啟動期！${formatRerollOdds(rules, level, rerollCost)}卡 30–50 金慢刷追核心 ${rerollCost} 費三星。`
        : `現在正是 ${level} 等啟動期！搜牌找出核心主C與主坦二星。`,
      late: level === 7
        ? `核心 3 費三星後再補 ${formatLevelUpXp(rules, 8)} 拉 8 等補齊陣容上限。`
        : '核心成型後依血量與經濟補齊高費與功能裝備。',
      missed: '若錯過啟動時機或血量過低，先鎖血並考慮轉陣。',
    },
  };
}

// Cached guides can outlive a rules update. Keep their prose and replace expired rule values.
export function withActiveRuleText(text: string, rules: RuleTextRules): string {
  if (!/(?:升|拉)\s*8(?!\d)/.test(text)) return text;
  const experience = formatLevelUpXp(rules, 8);
  return text.replace(
    /(?:(?<![\d.-])(\d+\.\d+[a-z]?)\s*)?(升\s*8(?!\d)\s*[（(]?\s*(?:所需經驗值?|需要|需|要)?\s*)(\d+\s*XP|未提供經驗值)(\s*[（(]比\s*S\d+\s*[多少]\s*\d+\s*XP[）)])?/g,
    (_, oldPatch: string | undefined, prefix: string, oldExperience: string, comparison = '') => {
      const patch = oldPatch && rules.patch ? `${rules.patch} ` : '';
      const sameExperience = oldExperience.replace(/\s/g, '') === experience.replace(/\s/g, '');
      const samePatch = !oldPatch || oldPatch === rules.patch;
      return `${patch}${prefix}${experience}${sameExperience && samePatch ? comparison : ''}`;
    },
  ).replace(/(?<![\d.-])\d+\.\d+[a-z]?\s*(?=升\s*8(?!\d))/g, rules.patch ? `${rules.patch} ` : '')
    .replace(/(?:\d+\s*XP|未提供經驗值)(?=\s*拉\s*8(?!\d))/g, experience);
}

export function withCompRuleText<T extends CompRuleText>(comp: T, rules: RuleTextRules): T {
  const guide = comp.howToPlay;
  if (!guide) return comp;
  const spike = comp.activationLevel === 7 ? guide.spike.replace(
    /(?:\d+(?:\.\d+)?\s*%\s*機率出\s*3\s*費，|3 費商店機率(?:為 0%，可刷出時再|未提供，確認可刷出後再))(?=卡)/g,
    formatRerollOdds(rules, 7, 3),
  ) : guide.spike;
  return { ...comp, howToPlay: {
    early: withActiveRuleText(guide.early, rules),
    spike: withActiveRuleText(spike, rules),
    late: withActiveRuleText(guide.late, rules),
    missed: withActiveRuleText(guide.missed, rules),
  } };
}
