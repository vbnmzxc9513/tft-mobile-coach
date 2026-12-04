import React, { useMemo, useState } from 'react';
import { Hammer, Plus, Sparkles, X } from 'lucide-react';
import type { LiveDetectionFrame, S19DataBundle } from '../types';
import type { NextPickRecommendation, ScoredItemRecommendation } from '../lib/scoringEngine';

interface NextPickPanelProps {
  s19: S19DataBundle;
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
};

export const NextPickPanel: React.FC<NextPickPanelProps> = ({
  s19,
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
  const [unitSearch, setUnitSearch] = useState('');

  const champMap = useMemo(
    () => new Map(s19.catalog.champions.map((c) => [c.id, c])),
    [s19.catalog.champions]
  );

  const searchMatches = useMemo(() => {
    const q = unitSearch.trim().toLowerCase();
    if (!q) return [];
    return s19.catalog.champions
      .filter((c) => !boardUnitIds.includes(c.id) && (c.name.toLowerCase().includes(q) || c.id.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [unitSearch, s19.catalog.champions, boardUnitIds]);

  const shopQuickAdd = useMemo(() => {
    if (!detection?.shop) return [];
    const seen = new Set<string>();
    return detection.shop
      .filter((s) => s.championId && !boardUnitIds.includes(s.championId) && !seen.has(s.championId) && seen.add(s.championId))
      .slice(0, 5);
  }, [detection, boardUnitIds]);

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

      {/* My Current Board Units quick editor */}
      {!compact && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10.5, color: '#94a3b8', marginBottom: 4 }}>
            我的盤面棋子（點選加入後，即時重算過渡核心、羈絆補位與進牌優先度）：
          </div>
          {boardUnitIds.length > 0 && (
            <div className="chip-row" style={{ marginBottom: 5 }}>
              {boardUnitIds.map((id) => {
                const c = champMap.get(id);
                return (
                  <button
                    key={id}
                    className="chip selected"
                    style={{ fontSize: 10.5, padding: '2px 7px' }}
                    onClick={() => onRemoveBoardUnit(id)}
                    title="點擊從盤面移除"
                  >
                    <span className={`cost-${c?.cost || 1}`}>{c?.name || id}</span>
                    <X size={10} />
                  </button>
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
            <input
              className="input-field"
              style={{ fontSize: 11, padding: '4px 8px' }}
              value={unitSearch}
              onChange={(e) => setUnitSearch(e.target.value)}
              placeholder="輸入英雄名加入盤面（如：蓋倫、妮可、阿璃）…"
            />
          </div>

          {searchMatches.length > 0 && (
            <div className="chip-row" style={{ marginTop: 5 }}>
              {searchMatches.map((c) => (
                <button
                  key={c.id}
                  className="chip cyan"
                  style={{ fontSize: 10.5, padding: '2px 7px' }}
                  onClick={() => {
                    onAddBoardUnit(c.id);
                    setUnitSearch('');
                  }}
                >
                  <Plus size={10} /> <span className={`cost-${c.cost}`}>{c.cost}費 {c.name}</span>
                </button>
              ))}
            </div>
          )}

          {shopQuickAdd.length > 0 && !unitSearch.trim() && (
            <div style={{ marginTop: 5, display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10, color: '#64748b' }}>商店快加：</span>
              {shopQuickAdd.map((s) => (
                <button
                  key={`sq-${s.slot}-${s.championId}`}
                  className="chip"
                  style={{ fontSize: 10, padding: '1px 6px' }}
                  onClick={() => s.championId && onAddBoardUnit(s.championId)}
                >
                  <Plus size={9} /> {s.name}
                </button>
              ))}
            </div>
          )}
        </div>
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

                {!isOwned && (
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
                  {p.rollHitPct > 0 ? (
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
