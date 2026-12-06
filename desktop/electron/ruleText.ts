export interface RuleTextRules {
  patch?: string;
  experience?: { xp_to_next_level?: Record<string, number> };
  shop?: {
    cost_order?: number[];
    slot_odds_percent_by_level?: Record<string, number[]>;
  };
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
