import React from 'react';
import { Hammer, Plus, Sparkles } from 'lucide-react';
import type { LiveDetectionFrame, LiveStatsBundle, S19DataBundle } from '../types';
import type { NextPickRecommendation, ScoredItemRecommendation } from '../lib/scoringEngine';
import { BoardUnitEditor } from './BoardUnitEditor';

interface NextPickPanelProps {
  s19: S19DataBundle;
  championStats: LiveStatsBundle['champions'];
  currentLevel: number;
  boardUnitIds: string[];
  detection: LiveDetectionFrame | null;
  nextPicks: NextPickRecommendation[];
  recommendedItems: ScoredItemRecommendation[];
  compact?: boolean;
  onAddBoardUnit: (championId: string) => void;
  onRemoveBoardUnit: (championId: string) => void;
  onClearBoardUnits: () => void;
}

const TAG_COLORS: Record<NextPickRecommendation['pickTag'], string> = {
  核心必拿: '#f5c451',
  補羈絆: '#34d399',
  帶裝打工: '#22d3ee',
  多陣彈性: '#a78bfa',
  強勢過渡: '#94a3b8',
  解鎖首刷: '#f5c451',
};

export const NextPickPanel: React.FC<NextPickPanelProps> = ({
  s19,
  championStats,
  currentLevel,
  boardUnitIds,
  detection,
  nextPicks,
  recommendedItems,
  compact = false,
  onAddBoardUnit,
  onRemoveBoardUnit,
  onClearBoardUnits,
}) => {
  const shownPicks = compact ? nextPicks.slice(0, 3) : nextPicks.slice(0, 5);
  const shownItems = compact ? recommendedItems.slice(0, 2) : recommendedItems.slice(0, 3);

  return (
    <div className="card">
      <div className="section-label">
        <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#67e8f9' }}>
          <Sparkles size={12} /> 盤面進牌推薦（Lv{currentLevel} 邊際評分＋單刷機率）
        </span>
        {boardUnitIds.length > 0 && (
          <button
            onClick={onClearBoardUnits}
            style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 10.5 }}
          >
            清空盤面 ({boardUnitIds.length})
          </button>
        )}
      </div>

      {!compact && (
        <BoardUnitEditor
          s19={s19}
          championStats={championStats}
          boardUnitIds={boardUnitIds}
          detection={detection}
          onAddBoardUnit={onAddBoardUnit}
          onRemoveBoardUnit={onRemoveBoardUnit}
        />
      )}

      {/* Ranked Next-Pick Units */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {shownPicks.map((p) => {
          const tagColor = TAG_COLORS[p.pickTag];
          const isOwned = boardUnitIds.includes(p.championId);
          return (
            <div
              key={p.championId}
              style={{
                padding: '6px 8px',
                borderRadius: 8,
                background: p.inShopNow ? 'rgba(245, 196, 81, 0.12)' : 'rgba(15, 23, 42, 0.7)',
                border: p.inShopNow
                  ? '1px solid rgba(245, 196, 81, 0.5)'
                  : '1px solid rgba(148, 163, 184, 0.16)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 800,
                      padding: '1px 6px',
                      borderRadius: 999,
                      background: `${tagColor}22`,
                      color: tagColor,
                      border: `1px solid ${tagColor}88`,
                    }}
                  >
                    {p.score}分
                  </span>
                  <span className={`tier-pill tier-${p.tier}`}>{p.tier}</span>
                  <strong className={`cost-${p.cost}`} style={{ fontSize: 12 }}>
                    {p.cost}費 {p.name}
                  </strong>
                  <span style={{ fontSize: 10, color: tagColor, fontWeight: 700 }}>[{p.pickTag}]</span>
                  {p.inShopNow && <span className="patch-badge">商店中</span>}
                </div>

                {!isOwned && !p.guaranteedFirstRefresh && (
                  <button
                    className="icon-btn"
                    style={{ fontSize: 10, padding: '2px 6px' }}
                    onClick={() => onAddBoardUnit(p.championId)}
                    title="加入我的盤面"
                  >
                    <Plus size={10} /> 拿牌
                  </button>
                )}
              </div>

              <div style={{ marginTop: 3, fontSize: 10.5, color: '#cbd5e1', display: 'flex', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                <span>{p.reason}</span>
                <span style={{ color: '#94a3b8' }}>
                  均 <strong style={{ color: '#fde68a' }}>#{p.avgPlace.toFixed(2)}</strong> · 前四 {p.top4Rate}% ·{' '}
                  {p.guaranteedFirstRefresh ? (
                    <strong style={{ color: '#fde68a' }}>解鎖首刷</strong>
                  ) : p.rollHitPct > 0 ? (
                    <>
                      單刷 <strong style={{ color: '#67e8f9' }}>{p.rollHitPct}%</strong>
                    </>
                  ) : (
                    <strong style={{ color: '#fde68a' }}>商店現有</strong>
                  )}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Recommended Flexible Slam Items */}
      {shownItems.length > 0 && (
        <div style={{ marginTop: 8, paddingTop: 7, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: '#fde68a', display: 'flex', alignItems: 'center', gap: 4, marginBottom: 5 }}>
            <Hammer size={11} /> 推薦泛用合裝（ItemScore：排位＋出路彈性＋即戰力）
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {shownItems.map((it) => (
              <div
                key={it.itemId}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 7px',
                  borderRadius: 7,
                  background: it.canCraftNow ? 'rgba(52, 211, 153, 0.12)' : 'rgba(15, 23, 42, 0.55)',
                  border: it.canCraftNow
                    ? '1px solid rgba(52, 211, 153, 0.45)'
                    : '1px solid rgba(148, 163, 184, 0.14)',
                  fontSize: 10.5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  <strong style={{ color: it.canCraftNow ? '#34d399' : '#fde68a' }}>{it.score}分</strong>
                  <strong style={{ color: '#f8fafc' }}>{it.name}</strong>
                  <span style={{ color: '#94a3b8' }}>({it.componentNames.join('+')})</span>
                  {it.canCraftNow && <span className="patch-badge">可直接合</span>}
                </div>
                <span style={{ color: '#cbd5e1', whiteSpace: 'nowrap' }}>
                  通往 {it.viableCompCount} 陣 · 給 {it.recommendedHolder}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
