import { withActiveRuleText } from './ruleText';
import type { EconomyBenchmarksConfig, S19DataBundle } from '../types';

export interface RoundEconBenchmark {
  round: string;
  stage: number;
  expectedLevel: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  note: string;
}

export type EconStatus = 'rich' | 'above' | 'normal' | 'low' | 'critical';

export interface GoldPrEvaluation {
  round: string;
  gold: number;
  effectiveGold: number;
  pr: number; // 1..99
  status: EconStatus;
  verdictLabel: string;
  statusColor: string;
  benchmark: RoundEconBenchmark;
  interestTip: string;
  levelTip: string;
  actionTip: string;
  methodologyNote: string;
}

/**
 * Fallback ranked economy benchmarks by key round.
 * Runtime prefers externalized `rules.economy_benchmarks` from the active data pack
 * so future patch XP/economy changes hot-reload without recompiling the app.
 */
export const ROUND_ECON_BENCHMARKS: RoundEconBenchmark[] = [
  { round: '2-1', stage: 2, expectedLevel: 4, p25: 4, p50: 8, p75: 13, p90: 20, note: '開局首回合，看是否能卡 10 利息或拉 4 打連勝' },
  { round: '2-3', stage: 2, expectedLevel: 4, p25: 10, p50: 16, p75: 22, p90: 30, note: '2-3 目標通常吃 10～20 利息；賭瑟菈紛會先刷 4 次' },
  { round: '2-5', stage: 2, expectedLevel: 5, p25: 14, p50: 22, p75: 32, p90: 42, note: '選秀後節點，連勝拉 5 或存 20～30 金吃利息' },
  { round: '2-7', stage: 2, expectedLevel: 5, p25: 22, p50: 32, p75: 44, p90: 55, note: '野怪關前，健康經濟多半已達 30～40+ 金' },
  { round: '3-2', stage: 3, expectedLevel: 6, p25: 24, p50: 36, p75: 50, p90: 64, note: '3-2 拉 6 關鍵回合，評估是否需要小刷補前排' },
  { round: '3-5', stage: 3, expectedLevel: 7, p25: 22, p50: 36, p75: 50, p90: 66, note: '拉 7 過渡點，為 4-2 升 8 存預備金' },
  { round: '4-1', stage: 4, expectedLevel: 7, p25: 32, p50: 48, p75: 62, p90: 78, note: '4-1 升 8 前夕，依目前經驗值規劃升等和刷牌預算' },
  { round: '4-2', stage: 4, expectedLevel: 8, p25: 18, p50: 32, p75: 48, p90: 64, note: '4-2 升 8 後剩餘刷牌預算（30+ 金較穩抽出 4 費二星）' },
  { round: '4-5', stage: 4, expectedLevel: 8, p25: 16, p50: 30, p75: 46, p90: 62, note: '8 等穩血回存期，判斷留在 8 等補星或存錢上 9' },
  { round: '5-1', stage: 5, expectedLevel: 8, p25: 20, p50: 36, p75: 52, p90: 70, note: '後期決戰前，決定抽乾保分或上 9 追 5／7 費上限' },
  { round: '5-5', stage: 5, expectedLevel: 9, p25: 12, p50: 24, p75: 40, p90: 56, note: '5 階段尾聲決戰，視血量決定抽乾找二星 5 費或鎖血吃雞' },
];

export const DEFAULT_ROUND_BY_STAGE: Record<number, string> = {
  2: '2-3',
  3: '3-2',
  4: '4-2',
  5: '5-1',
};

export function getActiveBenchmarks(config?: EconomyBenchmarksConfig): RoundEconBenchmark[] {
  return config?.rounds?.length ? config.rounds : ROUND_ECON_BENCHMARKS;
}

export function getDefaultRoundForStage(stageNum: number, config?: EconomyBenchmarksConfig): string {
  return config?.default_round_by_stage?.[String(stageNum)] || DEFAULT_ROUND_BY_STAGE[stageNum] || '2-3';
}

export function getBenchmarkForRound(
  round: string,
  fallbackStageNum = 2,
  config?: EconomyBenchmarksConfig
): RoundEconBenchmark {
  const list = getActiveBenchmarks(config);
  const exact = list.find((b) => b.round === round);
  if (exact) return exact;
  const stageDefault = getDefaultRoundForStage(fallbackStageNum, config);
  return list.find((b) => b.round === stageDefault) || list[0];
}

function interpolatePr(value: number, p25: number, p50: number, p75: number, p90: number): number {
  const p05 = Math.max(0, p25 - (p50 - p25));
  const p98 = p90 + Math.max(12, (p90 - p75) * 1.4);

  if (value <= p05) {
    if (p05 <= 0) return value <= 0 ? 5 : 10;
    return Math.max(1, Math.round(1 + (value / p05) * 9));
  }
  if (value <= p25) {
    return Math.round(10 + ((value - p05) / Math.max(1, p25 - p05)) * 15);
  }
  if (value <= p50) {
    return Math.round(25 + ((value - p25) / Math.max(1, p50 - p25)) * 25);
  }
  if (value <= p75) {
    return Math.round(50 + ((value - p50) / Math.max(1, p75 - p50)) * 25);
  }
  if (value <= p90) {
    return Math.round(75 + ((value - p75) / Math.max(1, p90 - p75)) * 15);
  }
  if (value <= p98) {
    return Math.round(90 + ((value - p90) / Math.max(1, p98 - p90)) * 8);
  }
  return 99;
}

export function evaluateGoldPr(params: {
  round: string;
  stageNum: number;
  currentLevel: number;
  gold: number;
  config?: EconomyBenchmarksConfig;
  rules?: S19DataBundle['rules'];
}): GoldPrEvaluation {
  const { round, stageNum, currentLevel, config } = params;
  const gold = Math.max(0, Math.min(200, Math.round(params.gold)));
  const original = getBenchmarkForRound(round, stageNum, config);
  const benchmark = params.rules ? { ...original, note: withActiveRuleText(original.note, params.rules) } : original;

  const aheadBonus = config?.level_ahead_gold_bonus ?? 18;
  const behindPenalty = config?.level_behind_gold_penalty ?? 14;
  const levelDiff = currentLevel - benchmark.expectedLevel;
  const levelGoldAdjustment = levelDiff > 0 ? levelDiff * aheadBonus : levelDiff * behindPenalty;
  const effectiveGold = Math.max(0, gold + levelGoldAdjustment);

  const pr = Math.max(
    1,
    Math.min(99, interpolatePr(effectiveGold, benchmark.p25, benchmark.p50, benchmark.p75, benchmark.p90))
  );

  let status: EconStatus;
  let verdictLabel: string;
  let statusColor: string;
  let actionTip: string;

  if (pr >= 80) {
    status = 'rich';
    verdictLabel = '偏多（經濟大領先）';
    statusColor = '#f5c451';
    actionTip = '經濟遠超同階段平均！可穩吃 50 利息提前壓人口、衝高費 84 營運或規劃速 9 上限。';
  } else if (pr >= 60) {
    status = 'above';
    verdictLabel = '偏多（節奏健康）';
    statusColor = '#34d399';
    actionTip = '金錢充裕，保持 50 金利息線，在目標陣容啟動點（如 4-2 拉 8）有充足容錯可刷牌。';
  } else if (pr >= 40) {
    status = 'normal';
    verdictLabel = '適中（標準水準）';
    statusColor = '#22d3ee';
    actionTip = '經濟落在標準區間，照原定節奏存利息，非關鍵回合避免多刷掉下 10 金門檻。';
  } else if (pr >= 20) {
    status = 'low';
    verdictLabel = '偏少（經濟吃緊）';
    statusColor = '#fb923c';
    actionTip = '金錢落後同階段平均！優先賣掉非核心備戰牌湊 10／20／30 利息，勿強追高成本速 9。';
  } else {
    status = 'critical';
    verdictLabel = '嚴重偏少（急需止損）';
    statusColor = '#fb7185';
    actionTip = '經濟嚴重落後！切勿貪心拉高人口，改走便宜過渡／7–8 等抽二星鎖血保前四。';
  }

  // Interest breakpoint helper
  let interestTip: string;
  if (gold >= 50) {
    interestTip = `已吃滿 50 金利息上限（多出 ${gold - 50} 金可安心拿來拉等或慢刷）`;
  } else {
    const nextTen = (Math.floor(gold / 10) + 1) * 10;
    const diff = nextTen - gold;
    interestTip =
      diff <= 3
        ? `只差 ${diff} 金就到 ${nextTen} 利息門檻，建議賣無關備戰牌湊利息！`
        : `目前吃 ${Math.floor(gold / 10)} 塊利息，距離 ${nextTen} 金門檻差 ${diff} 金`;
  }

  const levelTip =
    levelDiff > 0
      ? `你已拉到 Lv${currentLevel}（領先 ${round} 標準 Lv${benchmark.expectedLevel}），PR 已把提前升等花費折算進去。`
      : levelDiff < 0
      ? `目前 Lv${currentLevel}（低於 ${round} 標準 Lv${benchmark.expectedLevel}，若走低費賭狗屬正常；走營運需預留升等錢）。`
      : `等級 Lv${currentLevel} 符合 ${round} 標準節奏（標準現金區間 ${benchmark.p25}～${benchmark.p75} 金，中位數 ${benchmark.p50} 金）。`;

  return {
    round,
    gold,
    effectiveGold,
    pr,
    status,
    verdictLabel,
    statusColor,
    benchmark,
    interestTip,
    levelTip,
    actionTip,
    methodologyNote:
      params.rules && config?.note ? withActiveRuleText(config.note, params.rules)
        : config?.note || '依當前賽季排位標準經濟曲線與等級折算估算（可隨資料包熱更新）',
  };
}
