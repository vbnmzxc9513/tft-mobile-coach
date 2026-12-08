import React, { useMemo, useState } from 'react';
import { Pin, PinOff, RefreshCw, Search, ShieldAlert, Unlock } from 'lucide-react';
import type { CompGuide, LiveCompStat, LiveStatsBundle, S19DataBundle } from '../types';
import { getPatchNotes } from '../../shared/patchNotes';
import type { UnlockTaskResolution } from '../lib/unlockState';
import { describeRouteBlock, type AugmentChoices } from '../lib/strategy';
import { evaluateAugmentFit, getAugmentFitPriority } from '../lib/augmentFit';
import type { CompRecommendation } from '../lib/compEngine';
import type { LockedCompTarget } from '../lib/lockedPlanEngine';

interface StatsTabProps {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  pinnedCompId: string | null;
  pinnedComp?: LockedCompTarget | CompGuide | LiveCompStat | null;
  topViableRoutes?: readonly CompRecommendation[];
  stageNum?: number | null;
  currentLevel?: number | null;
  goldPr?: number | null;
  augmentChoices?: AugmentChoices;
  unlockTasks?: UnlockTaskResolution;
  onRefreshStats: () => Promise<void>;
  onSetPinnedComp: (compId: string | null) => Promise<void>;
}

type StatsSubTab = 'comps' | 'champions' | 'items' | 'augments';
type SortKey = 'avgPlace' | 'winRate' | 'top4Rate' | 'games';

export const StatsTab: React.FC<StatsTabProps> = ({
  s19,
  liveStats,
  pinnedCompId,
  pinnedComp,
  topViableRoutes,
  stageNum,
  currentLevel,
  goldPr,
  augmentChoices,
  unlockTasks,
  onRefreshStats,
  onSetPinnedComp,
}) => {
  const [subTab, setSubTab] = useState<StatsSubTab>('comps');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('avgPlace');
  const [costFilter, setCostFilter] = useState<number | null>(null);
  const [rarityFilter, setRarityFilter] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const { rulesPatch, reworks } = getPatchNotes(s19.rules, s19.current.patch);

  const craftableById = useMemo(
    () => new Map(s19.catalog.craftable_items.map((i) => [i.id, i])),
    [s19.catalog.craftable_items]
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshStats();
    } finally {
      setRefreshing(false);
    }
  };

  const championsList = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.values(liveStats.champions)
      .filter((c) => {
        if (costFilter !== null && c.cost !== costFilter) return false;
        if (!q) return true;
        return `${c.name} ${c.traits.join(' ')} ${c.recommendItems.join(' ')}`.toLowerCase().includes(q);
      })
      .sort((a, b) => (sortBy === 'avgPlace' ? a.avgPlace - b.avgPlace : b[sortBy] - a[sortBy]));
  }, [liveStats.champions, costFilter, query, sortBy]);

  const itemsList = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.values(liveStats.items)
      .filter((item) => {
        if (item.games < 200) return false;
        if (!q) return true;
        const recipe = craftableById.get(item.id)?.component_names.join(' ') || '';
        return `${item.name} ${recipe} ${item.desc}`.toLowerCase().includes(q);
      })
      .sort((a, b) => (sortBy === 'avgPlace' ? a.avgPlace - b.avgPlace : b[sortBy] - a[sortBy]));
  }, [liveStats.items, query, sortBy, craftableById]);

  const compsList = useMemo(() => {
    const q = query.trim().toLowerCase();
    return liveStats.liveComps
      .filter((c) => {
        if (!q) return true;
        return `${c.name} ${c.unitNames.join(' ')} ${c.levelling}`.toLowerCase().includes(q);
      })
      .sort((a, b) => (sortBy === 'avgPlace' ? a.avgPlace - b.avgPlace : b[sortBy] - a[sortBy]));
  }, [liveStats.liveComps, query, sortBy]);

  const resolvedPinnedComp = useMemo(() => {
    if (pinnedComp) return pinnedComp;
    if (!pinnedCompId) return null;
    return (
      liveStats.liveComps.find((comp) => comp.id === pinnedCompId)
      ?? s19.comps.comps.find((guide) => guide.id === pinnedCompId)
      ?? null
    );
  }, [pinnedComp, pinnedCompId, liveStats.liveComps, s19.comps.comps]);

  const augmentsList = useMemo(() => {
    const q = query.trim().toLowerCase();
    const fitContext = {
      pinnedComp: resolvedPinnedComp,
      topViableRoutes: topViableRoutes?.length ? topViableRoutes.slice(0, 5) : undefined,
      stageNum,
      currentLevel,
      goldPr,
      augmentChoices,
    };
    return Object.values(liveStats.augments)
      .map((aug) => ({
        aug,
        fit: evaluateAugmentFit(aug.id, s19, fitContext),
      }))
      .filter(({ aug, fit }) => {
        if (rarityFilter !== null && aug.rarity !== rarityFilter) return false;
        if (!q) return true;
        return `${aug.name} ${aug.desc} ${aug.rarityLabel} ${fit.badge ?? ''} ${fit.matchedCompNames.join(' ')} ${fit.reasons.join(' ')}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
        const fitDiff = getAugmentFitPriority(b.fit.fitLevel) - getAugmentFitPriority(a.fit.fitLevel);
        if (fitDiff !== 0) return fitDiff;
        if (b.aug.rarity !== a.aug.rarity) return b.aug.rarity - a.aug.rarity;
        return a.aug.name.localeCompare(b.aug.name, 'zh-Hant');
      })
      .slice(0, 80);
  }, [liveStats.augments, rarityFilter, query, s19, resolvedPinnedComp, topViableRoutes, stageNum, currentLevel, goldPr, augmentChoices]);

  return (
    <div className="tab-body">
      <div className="subtabs">
        <button className={`subtab ${subTab === 'comps' ? 'active' : ''}`} onClick={() => setSubTab('comps')}>
          陣容榜
        </button>
        <button className={`subtab ${subTab === 'champions' ? 'active' : ''}`} onClick={() => setSubTab('champions')}>
          英雄榜
        </button>
        <button className={`subtab ${subTab === 'items' ? 'active' : ''}`} onClick={() => setSubTab('items')}>
          裝備榜
        </button>
        <button className={`subtab ${subTab === 'augments' ? 'active' : ''}`} onClick={() => setSubTab('augments')}>
          增幅榜
        </button>
      </div>

      <div className="scroll-pane">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: '#94a3b8' }}>
          <span>
            版本 <strong style={{ color: '#fde68a' }}>{liveStats.patch}</strong> · 已分析{' '}
            <strong style={{ color: '#22d3ee' }}>{liveStats.totalBoardsAnalyzed.toLocaleString()}</strong> 場
          </span>
          <button className="icon-btn" onClick={() => void handleRefresh()} disabled={refreshing}>
            <RefreshCw size={11} /> {refreshing ? '同步中…' : '更新數據'}
          </button>
        </div>

        <div style={{ position: 'relative' }}>
          <Search
            size={13}
            style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: '#64748b' }}
          />
          <input
            className="input-field"
            style={{ paddingLeft: 28 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              subTab === 'comps'
                ? '搜尋陣容或核心英雄（如：阿璃、燼、爵士、斯米奇）'
                : subTab === 'champions'
                ? '搜尋 94 位英雄、羈絆或推薦裝…'
                : subTab === 'items'
                ? '搜尋 145 件裝備勝率與合成配方…'
                : '搜尋 355 個 S19 增幅裝置…'
            }
          />
        </div>

        {subTab !== 'augments' && (
          <div className="chip-row">
            {(
              [
                ['avgPlace', '均名優先'],
                ['winRate', '吃雞率'],
                ['top4Rate', '前四率'],
                ['games', '熱門場次'],
              ] as Array<[SortKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                className={`chip ${sortBy === key ? 'selected' : ''}`}
                onClick={() => setSortBy(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {/* LIVE META COMPS */}
        {subTab === 'comps' &&
          compsList.map((comp) => {
            const isPinned = pinnedCompId === comp.id;
            const blocked = describeRouteBlock(s19, comp, augmentChoices, unlockTasks);
            return (
              <div key={comp.id} className={`card ${isPinned && !blocked ? 'card-gold' : ''}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    <span className={`tier-pill tier-${comp.tier}`}>{comp.tier}</span>
                    <strong style={{ fontSize: 12.5 }}>{comp.name}</strong>
                    <span className="patch-badge">{comp.activationLevel}等啟動</span>
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      className="icon-btn"
                      onClick={() => void navigator.clipboard?.writeText(comp.teamCode).catch(() => {})}
                      title="複製 TFT 組建陣容代碼"
                    >
                      <span>代碼</span>
                    </button>
                    <button
                      className={`icon-btn ${isPinned ? 'active' : ''}`}
                      onClick={() => void onSetPinnedComp(isPinned ? null : comp.id)}
                      disabled={Boolean(blocked && !isPinned)}
                      title={blocked ?? '釘選後，商店出現該陣容英雄會自動金框高亮'}
                    >
                      {isPinned ? <PinOff size={11} /> : <Pin size={11} />}
                      <span>{isPinned ? blocked ? '解除釘選' : '已釘選' : '釘選'}</span>
                    </button>
                  </div>
                </div>

                {blocked && <small>{blocked}</small>}
                <div className="stat-grid-row" style={{ marginTop: 6 }}>
                  <span>
                    吃雞 <strong style={{ color: '#22d3ee' }}>{comp.winRate}%</strong>
                  </span>
                  <span>
                    前四 <strong style={{ color: '#34d399' }}>{comp.top4Rate}%</strong>
                  </span>
                  <span>
                    均名 <strong style={{ color: '#fde68a' }}>#{comp.avgPlace.toFixed(2)}</strong>
                  </span>
                  <span style={{ color: '#94a3b8' }}>{comp.games.toLocaleString()}場</span>
                </div>

                {comp.builds.length > 0 && (
                  <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {comp.builds.slice(0, 3).map((b, idx) => (
                      <div key={idx} style={{ fontSize: 10.5, color: '#cbd5e1' }}>
                        • <strong style={{ color: b.roleLabel === '核心主坦' ? '#34d399' : '#fde68a' }}>[{b.roleLabel}]</strong>{' '}
                        <strong>{b.championName}</strong>：{b.items.join(' + ')}
                      </div>
                    ))}
                  </div>
                )}

                {comp.supportUnits.length > 0 && (
                  <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 4 }}>
                    副角：{comp.supportUnits.map((u) => u.name).join('、')}
                  </div>
                )}
              </div>
            );
          })}

        {/* LIVE CHAMPIONS */}
        {subTab === 'champions' && (
          <>
            <div className="chip-row">
              {[null, 1, 2, 3, 4, 5, 7].map((c) => (
                <button
                  key={String(c)}
                  className={`chip ${costFilter === c ? 'selected' : ''}`}
                  onClick={() => setCostFilter(c)}
                >
                  {c === null ? '全費用' : `${c}費`}
                </button>
              ))}
            </div>

            {championsList.map((champ) => (
              <div key={champ.id} className="card" style={{ padding: '8px 10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className={`tier-pill tier-${champ.tier}`}>{champ.tier}</span>
                    <span className={`cost-${champ.cost}`} style={{ fontWeight: 700, fontSize: 12.5 }}>
                      {champ.cost}費 {champ.name}
                    </span>
                    {champ.unlockable && (
                      <span title="需局內解鎖">
                        <Unlock size={11} color="#a78bfa" />
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: '#e2e8f0' }}>
                    <strong style={{ color: '#fde68a' }}>#{champ.avgPlace.toFixed(2)}</strong> · 前四{' '}
                    <span style={{ color: '#34d399' }}>{champ.top4Rate}%</span> · 勝{' '}
                    <span style={{ color: '#22d3ee' }}>{champ.winRate}%</span>
                  </div>
                </div>
                <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 3, display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <span>
                    {champ.traits.join(' / ')}
                    {champ.recommendItems.length > 0 && ` · 推裝：${champ.recommendItems.slice(0, 3).join('、')}`}
                  </span>
                  <span style={{ whiteSpace: 'nowrap' }}>{champ.games.toLocaleString()}場</span>
                </div>
              </div>
            ))}
          </>
        )}

        {/* LIVE ITEMS */}
        {subTab === 'items' &&
          itemsList.map((item) => {
            const recipe = craftableById.get(item.id);
            const rework = reworks[item.id];
            return (
              <div key={item.id} className={`card ${rework ? 'card-gold' : ''}`} style={{ padding: '8px 10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className={`tier-pill tier-${item.tier}`}>{item.tier}</span>
                    <strong style={{ fontSize: 12.5 }}>{item.name}</strong>
                  </div>
                  <div style={{ fontSize: 11 }}>
                    <strong style={{ color: '#fde68a' }}>#{item.avgPlace.toFixed(2)}</strong> · 前四{' '}
                    <span style={{ color: '#34d399' }}>{item.top4Rate}%</span> · 勝{' '}
                    <span style={{ color: '#22d3ee' }}>{item.winRate}%</span>
                  </div>
                </div>
                {recipe && (
                  <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 2 }}>
                    合成：{recipe.component_names.join(' + ')} · {item.games.toLocaleString()} 場
                  </div>
                )}
                {rework && (
                  <div style={{ fontSize: 10.5, color: '#fde68a', marginTop: 3 }}>
                    {rulesPatch} 改動：{rework}
                  </div>
                )}
              </div>
            );
          })}

        {/* AUGMENTS */}
        {subTab === 'augments' && (
          <>
            <div className="card" style={{ fontSize: 11, color: '#cbd5e1', borderColor: 'rgba(245,196,81,0.3)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#fde68a', fontWeight: 700, marginBottom: 3 }}>
                <ShieldAlert size={12} /> 關於增幅勝率說明（Riot 政策）
              </div>
              {liveStats.sources.augmentStatsNote}
            </div>

            <div className="chip-row">
              {[
                [null, '全階級'],
                [1, '銀級'],
                [2, '金級'],
                [3, '稜鏡'],
              ].map(([r, label]) => (
                <button
                  key={String(r)}
                  className={`chip ${rarityFilter === r ? 'selected' : ''}`}
                  onClick={() => setRarityFilter(r as number | null)}
                >
                  {label}
                </button>
              ))}
            </div>

            {augmentsList.map(({ aug, fit }) => (
              <div key={aug.id} className="card" style={{ padding: '8px 10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {fit.badge && <span className={`patch-badge augment-fit-${fit.fitLevel}`}>{fit.badge}</span>}
                  <span className="patch-badge">{aug.rarityLabel}</span>
                  <strong style={{ fontSize: 12.5 }}>{aug.name}</strong>
                  {aug.isRound21 && <span style={{ fontSize: 10, color: '#94a3b8' }}>2-1限定</span>}
                </div>
                {fit.reasons.length > 0 && (
                  <div className="augment-fit-reasons">{fit.reasons.join(' · ')}</div>
                )}
                <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3 }}>{aug.desc}</div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
