import type { LiveStatsBundle, S19DataBundle } from '../types';
import type { GoldPrEvaluation } from './economyEngine';
import type { FlexRouteTreeSummary } from './scoringEngine';
import { getPatchNotes } from '../../electron/patchNotes';

export type RagChunkCategory = 'board_score' | 'next_pick' | 'roadmap' | 'champion' | 'item' | 'rule';

export interface RagEvidenceChunk {
  id: string;
  category: RagChunkCategory;
  categoryLabel: string;
  title: string;
  content: string;
  relevance: number; // 0..100
}

export interface RagRetrievalResult {
  query: string;
  latencyMs: number;
  totalIndexedChunks: number;
  chunks: RagEvidenceChunk[];
  promptBlock: string;
}

interface IndexedChunk {
  id: string;
  category: RagChunkCategory;
  categoryLabel: string;
  title: string;
  content: string;
  keywords: string[];
  alwaysIncludePriority: number; // > 0 means dynamic board context
}

function tokenizeQuery(text: string): string[] {
  const cleaned = text.toLowerCase().trim();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(/[\s,，、。？！?!:：;；/（）()]+/).filter(Boolean);
  const out = new Set<string>(rawTokens);
  // Also extract 2-char CJK bigrams so Chinese questions match hero/item names without external tokenizer
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const run of cjkRuns) {
    out.add(run);
    for (let i = 0; i < run.length - 1; i += 1) {
      out.add(run.slice(i, i + 2));
    }
  }
  return [...out];
}

export function retrieveLocalRagContext(params: {
  query: string;
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  stageNum: number;
  currentLevel: number;
  goldEvaluation: GoldPrEvaluation;
  boardUnitIds: string[];
  selectedComponentNames: string[];
  routeTree: FlexRouteTreeSummary | null;
  topK?: number;
}): RagRetrievalResult {
  const started = performance.now();
  const {
    query,
    s19,
    liveStats,
    stageNum,
    currentLevel,
    goldEvaluation,
    boardUnitIds,
    selectedComponentNames,
    routeTree,
    topK = 6,
  } = params;

  const index: IndexedChunk[] = [];
  const champNameById = new Map(s19.catalog.champions.map((c) => [c.id, c.name]));

  // 1. Dynamic Board & Dual-Horizon Comp Score Chunks (Always high priority)
  if (routeTree) {
    const boardNames = boardUnitIds.map((id) => champNameById.get(id) || id);
    const trans = routeTree.activeTransitionBoard;
    const branchLines = routeTree.branches.slice(0, 3).map(
      (b, idx) =>
        `${idx + 1}. [${b.comp.tier}] ${b.comp.name}（${b.comp.activationLabel}｜${b.windowBadge}）：總分 ${b.totalScore}（過渡分 ${b.transitionScore} / 終陣分 ${b.endgameScore} / 經濟契合 ${b.econFitScore}）｜均名 #${b.comp.avgPlace}｜前四 ${b.comp.top4Rate}%｜吃雞 ${b.comp.winRate}%`
    );

    index.push({
      id: 'dyn-board-routes',
      category: 'board_score',
      categoryLabel: '雙視角陣容評分',
      title: `階段 ${stageNum} Lv${currentLevel} 彈性過渡 → Top 3 終陣分支`,
      content: [
        `權重公式：${routeTree.stageWeights.label}｜經濟：${goldEvaluation.round} ${goldEvaluation.gold}金（PR ${goldEvaluation.pr}，${goldEvaluation.verdictLabel}）`,
        `目前盤面棋子：${boardNames.length ? boardNames.join('、') : '未手動鎖定（依自動偵測商店推算）'}｜散件：${selectedComponentNames.length ? selectedComponentNames.join('、') : '未指定'}`,
        `推薦過渡核心（Lv${trans.targetLevel}，順暢度 ${trans.smoothnessPct}%）：${trans.units.map((u) => `${u.name}[${u.roleTag}]`).join('、')}（${trans.holderSummary}）`,
        ...branchLines,
      ].join('\n'),
      keywords: [
        '陣容',
        '轉陣',
        '過渡',
        '分數',
        '路線',
        '推薦',
        ...routeTree.branches.slice(0, 3).map((b) => b.comp.name.toLowerCase()),
      ],
      alwaysIncludePriority: 100,
    });

    // 2. Dynamic Next-Pick & Flexible Item Slam Chunk
    const pickLines = routeTree.nextPicks.slice(0, 5).map(
      (p) =>
        `- ${p.name}（${p.cost}費｜${p.pickTag}）：進牌分 ${p.score}（當下 ${p.nowScore} / 終陣 ${p.endScore}）｜均#${p.avgPlace}｜${p.guaranteedFirstRefresh ? '解鎖首刷' : p.rollHitPct > 0 ? `單刷機率 ${p.rollHitPct}%` : '商店現有'}｜${p.reason}`
    );
    const itemLines = routeTree.recommendedItems.slice(0, 3).map(
      (it) =>
        `- ${it.name}（${it.canCraftNow ? '可直接合' : `差${2 - it.matchedCount}件`}）：裝備分 ${it.score}（排位 ${it.metaScore} / 泛用 ${it.flexScore} / 過渡 ${it.slamScore}）｜通往 ${it.viableCompCount} 套終陣｜建議給 ${it.recommendedHolder}`
    );

    index.push({
      id: 'dyn-next-picks',
      category: 'next_pick',
      categoryLabel: '進牌與合裝評分',
      title: `Lv${currentLevel} 盤面進牌 Top 5 與泛用合裝 Top 3`,
      content: ['[最推薦進牌]', ...pickLines, '[最推薦合裝]', ...itemLines].join('\n'),
      keywords: [
        '買誰',
        '進牌',
        '拿哪張',
        '商店',
        '裝備',
        '合什麼',
        '打工',
        ...routeTree.nextPicks.slice(0, 5).map((p) => p.name.toLowerCase()),
        ...routeTree.recommendedItems.slice(0, 3).map((i) => i.name.toLowerCase()),
      ],
      alwaysIncludePriority: 95,
    });

    // 3. Dynamic 4-Stage Roadmap for Primary Branch
    const primary = routeTree.branches[0];
    if (primary) {
      const rmLines = primary.roadmap.map(
        (n) =>
          `- ${n.stageLabel}（${n.targetLevelLabel}｜${n.targetGoldLabel}）：${n.headline}${n.unlockReminders.length ? `｜${n.unlockReminders[0]}` : ''}`
      );
      index.push({
        id: 'dyn-roadmap',
        category: 'roadmap',
        categoryLabel: '整局 Roadmap',
        title: `目標路線「${primary.comp.name}」4 階段升級路線圖`,
        content: rmLines.join('\n'),
        keywords: ['roadmap', '路線', '幾等', '啟動', '升等', '節奏', '解鎖', primary.comp.name.toLowerCase()],
        alwaysIncludePriority: 88,
      });
    }
  }

  // 4. Static Entity Knowledge Base: Champions (with unlockables & live ranked stats)
  for (const c of s19.catalog.champions) {
    const stat = liveStats.champions[c.id];
    const unlockText =
      c.unlockable && c.unlock
        ? `｜解鎖條件：${c.unlock.required_level ? `Lv${c.unlock.required_level}+ ` : ''}${c.unlock.conditions.map((x) => x.description).join('；')}`
        : '';
    const content = `${c.name}（${c.cost}費${c.unlockable ? '·解鎖卡' : ''}）：排位 ${stat?.tier || '?'} 級｜均名 #${stat?.avgPlace ?? '?'}｜前四 ${stat?.top4Rate ?? '?'}%｜吃雞 ${stat?.winRate ?? '?'}%｜羈絆：${stat?.traits.join('/') || '無'}｜推薦裝：${stat?.recommendItems.slice(0, 3).join('、') || '無'}${unlockText}`;
    index.push({
      id: `champ-${c.id}`,
      category: 'champion',
      categoryLabel: '英雄數據',
      title: `${c.name}（${c.cost}費${c.unlockable ? ' 🔓' : ''}）`,
      content,
      keywords: [c.name.toLowerCase(), c.id.toLowerCase(), ...(stat?.traits || []).map((t) => t.toLowerCase()), ...(c.unlockable ? ['解鎖'] : [])],
      alwaysIncludePriority: 0,
    });
  }

  // 5. Craftable items and reworks for the loaded rules patch.
  const { rulesPatch, reworks, levelEight } = getPatchNotes(s19.rules, s19.current.patch);
  for (const recipe of s19.catalog.craftable_items) {
    const stat = liveStats.items[recipe.id];
    const reworkNote = reworks[recipe.id] ? `｜${rulesPatch} 改動：${reworks[recipe.id]}` : '';
    index.push({
      id: `item-${recipe.id}`,
      category: 'item',
      categoryLabel: '裝備公式',
      title: `${recipe.name}（${recipe.component_names.join('＋')}）`,
      content: `${recipe.name}＝${recipe.component_names.join('＋')}｜排位 ${stat?.tier || '?'} 級｜均名 #${stat?.avgPlace ?? '?'}｜前四 ${stat?.top4Rate ?? '?'}%${reworkNote}`,
      keywords: [recipe.name.toLowerCase(), ...recipe.component_names.map((n) => n.toLowerCase()), '裝備', '合成'],
      alwaysIncludePriority: 0,
    });
  }

  // 6. Core Patch Rules Chunk
  index.push({
    id: 'rule-core',
    category: 'rule',
    categoryLabel: '版本規則',
    title: `Set ${s19.current.set} ${rulesPatch} 核心規則與經濟節奏`,
    content: `${levelEight}。${s19.rules.shop.legendary_pool_note ?? ''} ${goldEvaluation.interestTip} ${goldEvaluation.actionTip}`,
    keywords: ['經驗', 'xp', '升8', '升等', '利息', '經濟', '金錢', 'pr', '規則'],
    alwaysIncludePriority: 0,
  });

  // Hybrid retrieval: dynamic board priority + query token match scoring
  const qTokens = tokenizeQuery(query);
  const scoredChunks: RagEvidenceChunk[] = index.map((doc) => {
    let score = doc.alwaysIncludePriority;
    if (qTokens.length > 0) {
      const hay = `${doc.title} ${doc.content} ${doc.keywords.join(' ')}`.toLowerCase();
      let hits = 0;
      for (const tk of qTokens) {
        if (doc.keywords.some((k) => k === tk || (tk.length >= 2 && k.includes(tk)))) {
          hits += 28;
        } else if (tk.length >= 2 && hay.includes(tk)) {
          hits += 14;
        }
      }
      score += Math.min(95, hits);
    }
    return {
      id: doc.id,
      category: doc.category,
      categoryLabel: doc.categoryLabel,
      title: doc.title,
      content: doc.content,
      relevance: Math.min(100, Math.round(score)),
    };
  });

  scoredChunks.sort((a, b) => b.relevance - a.relevance);
  const selected = scoredChunks.filter((c) => c.relevance > 0).slice(0, topK);

  const promptBlock = selected
    .map((c, idx) => `[RAG#${idx + 1} · ${c.categoryLabel} · ${c.title}]\n${c.content}`)
    .join('\n\n');

  const latencyMs = Math.round((performance.now() - started) * 100) / 100;
  return {
    query,
    latencyMs,
    totalIndexedChunks: index.length,
    chunks: selected,
    promptBlock,
  };
}
