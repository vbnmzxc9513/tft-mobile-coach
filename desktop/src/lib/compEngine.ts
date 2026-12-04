import type { CraftableItemEntry, LiveCompStat, LiveDetectionFrame } from '../types';

export type ActivationWindowStatus = 'spike_now' | 'prepare' | 'late_cap' | 'too_late';

export interface CompRecommendation {
  comp: LiveCompStat;
  score: number;
  windowStatus: ActivationWindowStatus;
  windowBadge: string;
  actionNow: string;
  matchedUnitNames: string[];
  matchedComponentCount: number;
  isPinned: boolean;
}

export interface PivotSuggestion {
  reason: string;
  severity: 'urgent' | 'optional';
  currentComp: CompRecommendation;
  alternatives: CompRecommendation[];
}

export interface StageRecommendationResult {
  recommendations: CompRecommendation[];
  viableRecommendations: CompRecommendation[];
  topPick: CompRecommendation | null;
  pivotSuggestion: PivotSuggestion | null;
}

export function evaluateWindowStatus(
  comp: LiveCompStat,
  currentLevel: number,
  currentStageNum: number,
  isPinned: boolean
): { status: ActivationWindowStatus; badge: string; actionNow: string; timingScore: number } {
  const actLv = comp.activationLevel;

  // Reroll comps (Lv5 / Lv6 / Lv7): strictly penalize if player has already passed the activation level!
  if (actLv <= 7) {
    if (currentLevel > comp.maxViableLevel) {
      // If user already pinned and built it earlier, it's in late_cap rather than too_late to start
      if (isPinned && currentLevel <= comp.maxViableLevel + 2) {
        return {
          status: 'late_cap',
          badge: `已過 ${actLv} 等啟動（成型補上限）`,
          actionNow: comp.howToPlay.late,
          timingScore: 1.5,
        };
      }
      return {
        status: 'too_late',
        badge: `⛔ 已過 ${actLv} 等啟動點（太晚了）`,
        actionNow: comp.howToPlay.missed,
        timingScore: -12,
      };
    }
    if (currentLevel === actLv || (actLv === 5 && currentLevel === 4 && currentStageNum <= 2)) {
      return {
        status: 'spike_now',
        badge: `🟢 正值 ${actLv} 等啟動點`,
        actionNow: comp.howToPlay.spike,
        timingScore: 5,
      };
    }
    return {
      status: 'prepare',
      badge: `🟡 準備中（${actLv} 等啟動）`,
      actionNow: comp.howToPlay.early,
      timingScore: 2.5,
    };
  }

  // Fast 8 / Standard 4-cost comps
  if (actLv === 8) {
    if (currentLevel === 8 || (currentLevel === 7 && currentStageNum >= 4)) {
      return {
        status: 'spike_now',
        badge: '🟢 正值 8 等啟動點',
        actionNow: comp.howToPlay.spike,
        timingScore: 5,
      };
    }
    if (currentLevel >= 9) {
      return {
        status: 'late_cap',
        badge: '🔵 成型補 9 等上限',
        actionNow: comp.howToPlay.late,
        timingScore: 3,
      };
    }
    return {
      status: 'prepare',
      badge: '🟡 過渡存錢（4-2 拉 8 啟動）',
      actionNow: comp.howToPlay.early,
      timingScore: 3,
    };
  }

  // Fast 9 comps
  if (currentLevel >= 9) {
    return {
      status: 'spike_now',
      badge: '🟢 正值 9 等上限啟動',
      actionNow: comp.howToPlay.spike,
      timingScore: 5.5,
    };
  }
  if (currentLevel >= 7 && currentStageNum >= 4) {
    return {
      status: 'prepare',
      badge: '🟡 準備速 9（需高血／經濟）',
      actionNow: comp.howToPlay.early,
      timingScore: 2,
    };
  }
  return {
    status: 'prepare',
    badge: '🟡 連勝高血再考慮速 9',
    actionNow: comp.howToPlay.early,
    timingScore: 1,
  };
}

export function computeStageCompRecommendations(params: {
  liveComps: LiveCompStat[];
  craftableItems: CraftableItemEntry[];
  currentStageNum: number; // 2, 3, 4, 5
  currentLevel: number; // 4..9
  selectedComponentIds: string[];
  poolChampionIds: string[]; // Accumulated auto-detected shop units + user-entered units
  detection: LiveDetectionFrame | null;
  pinnedCompId: string | null;
  searchText?: string;
  goldPr?: number;
}): StageRecommendationResult {
  const {
    liveComps,
    craftableItems,
    currentStageNum,
    currentLevel,
    selectedComponentIds,
    poolChampionIds,
    detection,
    pinnedCompId,
    searchText = '',
    goldPr,
  } = params;

  const craftableCompMap = new Map(craftableItems.map((i) => [i.id, i.components]));

  // Combine user-selected components + auto-detected items (decomposed into base components)
  const effectiveComponents = new Set<string>(selectedComponentIds);
  if (detection?.items) {
    for (const detItem of detection.items) {
      if (detItem.itemId.startsWith('DA_Component_')) {
        effectiveComponents.add(detItem.itemId);
      } else {
        for (const baseComp of craftableCompMap.get(detItem.itemId) || []) {
          effectiveComponents.add(baseComp);
        }
      }
    }
  }

  // Combine accumulated pool units + currently visible shop units
  const seenUnits = new Set<string>(poolChampionIds);
  if (detection?.shop) {
    for (const slot of detection.shop) {
      if (slot.championId) seenUnits.add(slot.championId);
    }
  }

  const keyword = searchText.trim().toLowerCase();
  const tokens = keyword ? keyword.split(/[\s,，、/]+/).filter(Boolean) : [];

  const scored: CompRecommendation[] = liveComps.map((comp) => {
    const isPinned = pinnedCompId === comp.id;
    const timing = evaluateWindowStatus(comp, currentLevel, currentStageNum, isPinned);

    // 1. Live ranked meta strength score (lower avgPlace + higher winRate = stronger)
    const metaStrength = Math.max(0, (4.65 - comp.avgPlace) * 10) + comp.winRate * 0.12;

    // 2. Pool overlap score (core carries count double!)
    const coreCarryIds = new Set(comp.builds.map((b) => b.championId));
    let unitMatchScore = 0;
    const matchedUnitNames: string[] = [];
    comp.units.forEach((uid, idx) => {
      if (seenUnits.has(uid)) {
        const isCore = coreCarryIds.has(uid);
        unitMatchScore += isCore ? 3.2 : 1.5;
        matchedUnitNames.push(comp.unitNames[idx] || uid);
      }
    });

    // 3. Component synergy score
    const matchedComponentCount = comp.keyComponents.filter((cid) => effectiveComponents.has(cid)).length;
    const componentScore = matchedComponentCount * 2.1;

    // 4. Keyword match bonus
    let keywordBonus = 0;
    if (tokens.length > 0) {
      const hay = `${comp.name} ${comp.unitNames.join(' ')} ${comp.activationLabel} ${comp.builds.map((b) => b.items.join(' ')).join(' ')}`.toLowerCase();
      keywordBonus = tokens.filter((t) => hay.includes(t)).length * 4;
    }

    // 5. Economy PR adjustment (e.g. Fast 9 needs high economy; low economy favors cheaper spikes)
    let econScore = 0;
    let actionNow = timing.actionNow;
    if (typeof goldPr === 'number' && timing.status !== 'too_late') {
      if (comp.activationLevel >= 9) {
        if (goldPr < 35) {
          econScore -= 4.5;
          actionNow = `⚠️ 目前經濟偏少（PR ${goldPr}），不建議強衝 9 等，優先 8 等穩血！${actionNow}`;
        } else if (goldPr >= 75) {
          econScore += 2.5;
          actionNow = `💰 經濟大領先（PR ${goldPr}），非常適合衝 9 等上限！${actionNow}`;
        }
      } else if (comp.activationLevel === 8) {
        if (goldPr < 25 && currentStageNum >= 4) {
          econScore -= 1.8;
          actionNow = `⚠️ 目前經濟吃緊（PR ${goldPr}），4 階段升 8 預算有限，先鎖定二星前排止血再補副角。${actionNow}`;
        } else if (goldPr >= 75) {
          econScore += 1.0;
        }
      } else if (comp.activationLevel <= 6 && timing.status === 'spike_now') {
        if (goldPr >= 70) {
          econScore += 1.2;
          actionNow = `💰 經濟健康（PR ${goldPr}），可穩卡 50 金利息慢刷追三星。${actionNow}`;
        }
      }
    }

    const totalScore =
      Math.round((metaStrength + timing.timingScore + unitMatchScore + componentScore + keywordBonus + econScore) * 10) / 10;

    return {
      comp,
      score: totalScore,
      windowStatus: timing.status,
      windowBadge: timing.badge,
      actionNow,
      matchedUnitNames,
      matchedComponentCount,
      isPinned,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const viable = scored.filter((r) => r.windowStatus !== 'too_late');
  const topPick = viable[0] || scored[0] || null;

  // Pivot Advisor Logic: check if user has a pinned comp and should be asked whether to pivot!
  let pivotSuggestion: PivotSuggestion | null = null;
  if (pinnedCompId) {
    const pinnedRec = scored.find((r) => r.comp.id === pinnedCompId);
    if (pinnedRec) {
      const alternatives = viable.filter((r) => r.comp.id !== pinnedCompId).slice(0, 2);
      if (alternatives.length > 0) {
        if (pinnedRec.windowStatus === 'too_late') {
          pivotSuggestion = {
            reason: `你原本釘選的「${pinnedRec.comp.name}」是 ${pinnedRec.comp.activationLevel} 等啟動陣容，現在已 Lv${currentLevel} 錯過最佳啟動點！建議立刻轉陣保分：`,
            severity: 'urgent',
            currentComp: pinnedRec,
            alternatives,
          };
        } else if (alternatives[0].score >= pinnedRec.score + 3.5) {
          pivotSuggestion = {
            reason: `依你目前的階段（Lv${currentLevel}）、卡池來牌與裝備，有更契合且勝率更高的轉陣方向，要維持原陣還是轉陣？`,
            severity: 'optional',
            currentComp: pinnedRec,
            alternatives,
          };
        }
      }
    }
  }

  return {
    recommendations: scored,
    viableRecommendations: viable,
    topPick,
    pivotSuggestion,
  };
}
