// Both the coach prompt and the renderer need the rules patch, which can
// differ from the ranked-statistics patch. Older packs version their item keys.
export function getPatchNotes(rules: object, manifestPatch: string) {
  const data = rules as {
    patch?: string;
    experience?: { xp_to_next_level?: Record<string, number> };
    item_reworks?: Record<string, string>;
    [key: `item_reworks_${string}`]: Record<string, string> | undefined;
  };
  const rulesPatch = data.patch || manifestPatch;
  const xp = data.experience?.xp_to_next_level?.['7'];
  const reworks = data.item_reworks ?? data[`item_reworks_${rulesPatch.replaceAll('.', '_')}`] ?? {};
  return {
    rulesPatch,
    reworks,
    levelEight: Number.isFinite(xp) ? `7 升 8 需要 ${xp} XP` : '7 升 8 所需經驗值未提供',
  };
}
