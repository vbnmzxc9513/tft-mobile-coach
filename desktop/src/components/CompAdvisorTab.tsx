import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Camera,
  Check,
  Copy,
  Crown,
  RotateCcw,
  Shield,
  Sparkles,
  Unlock,
  Users,
} from 'lucide-react';
import type { LiveCompStat, LiveDetectionFrame, LiveStatsBundle, S19DataBundle } from '../types';
import type { CompRecommendation, StageRecommendationResult } from '../lib/compEngine';
import type { GoldPrEvaluation } from '../lib/economyEngine';
import type { RagRetrievalResult } from '../lib/ragRetriever';
import { FlexRouteTreeCard } from './FlexRouteTreeCard';
import { GoldPrCard } from './GoldPrCard';
import { NextPickPanel } from './NextPickPanel';
import { RagEvidenceDrawer } from './RagEvidenceDrawer';

interface CompAdvisorTabProps {
  s19: S19DataBundle;
  championStats: LiveStatsBundle['champions'];
  stageNum: number;
  currentLevel: number;
  goldEvaluation: GoldPrEvaluation | null;
  selectedComponentIds: string[];
  boardUnitIds: string[];
  poolUnitIds: string[];
  detection: LiveDetectionFrame | null;
  recommendationResult: StageRecommendationResult;
  ragResult: RagRetrievalResult | null;
  onChangeStage: (stageNum: number) => void;
  onChangeLevel: (level: number) => void;
  onChangeRound: (round: string) => void;
  onChangeGold: (gold: number) => void;
  onToggleComponent: (id: string) => void;
  onClearComponents: () => void;
  onAddBoardUnit: (id: string) => void;
  onRemoveBoardUnit: (id: string) => void;
  onClearBoardUnits: () => void;
  onResetPool: () => void;
  onSelectComp: (comp: LiveCompStat) => Promise<void>;
  onAskAiDirection: (extraNote: string, withScreenshot: boolean) => Promise<void>;
}

const STAGES = [
  { num: 2, label: '階段 2' },
  { num: 3, label: '階段 3' },
  { num: 4, label: '階段 4' },
  { num: 5, label: '階段 5+' },
];

const LEVELS = [4, 5, 6, 7, 8, 9];

export const CompAdvisorTab: React.FC<CompAdvisorTabProps> = ({
  s19,
  championStats,
  stageNum,
  currentLevel,
  goldEvaluation,
  selectedComponentIds,
  boardUnitIds,
  poolUnitIds,
  detection,
  recommendationResult,
  ragResult,
  onChangeStage,
  onChangeLevel,
  onChangeRound,
  onChangeGold,
  onToggleComponent,
  onClearComponents,
  onAddBoardUnit,
  onRemoveBoardUnit,
  onClearBoardUnits,
  onResetPool,
  onSelectComp,
  onAskAiDirection,
}) => {
  const [boardNote, setBoardNote] = useState('');
  const [hideTooLate, setHideTooLate] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [dismissedPivotId, setDismissedPivotId] = useState<string | null>(null);

  const champMap = useMemo(
    () => new Map(s19.catalog.champions.map((c) => [c.id, c])),
    [s19.catalog.champions]
  );

  const visibleList = useMemo(() => {
    const keyword = boardNote.trim().toLowerCase();
    const base = hideTooLate
      ? recommendationResult.viableRecommendations
      : recommendationResult.recommendations;
    if (!keyword) return base;
    const tokens = keyword.split(/[\s,，、/]+/).filter(Boolean);
    return base.filter((rec) => {
      const hay = `${rec.comp.name} ${rec.comp.unitNames.join(' ')} ${rec.comp.activationLabel} ${rec.comp.builds
        .map((b) => b.items.join(' '))
        .join(' ')}`.toLowerCase();
      return tokens.some((t) => hay.includes(t));
    });
  }, [hideTooLate, recommendationResult, boardNote]);

  const handleSelectAndCopy = async (comp: LiveCompStat) => {
    await onSelectComp(comp);
    setCopiedId(comp.id);
    setTimeout(() => setCopiedId((prev) => (prev === comp.id ? null : prev)), 2500);
  };

  const detectedShopNames = useMemo(() => {
    const ids = new Set<string>(poolUnitIds);
    detection?.shop.forEach((s) => {
      if (s.championId) ids.add(s.championId);
    });
    return [...ids].map((id) => champMap.get(id)?.name || id);
  }, [poolUnitIds, detection, champMap]);

  const pivot = recommendationResult.pivotSuggestion;
  const showPivotBanner =
    pivot && dismissedPivotId !== `${pivot.currentComp.comp.id}-${pivot.alternatives[0]?.comp.id}-${currentLevel}`;

  const renderCompCard = (rec: CompRecommendation, rankIndex: number) => {
    const { comp } = rec;
    const isTop = rankIndex === 0 && rec.windowStatus !== 'too_late';
    const isExpanded = expandedId === comp.id;
    const isTooLate = rec.windowStatus === 'too_late';

    return (
      <div
        key={comp.id}
        className={`card ${rec.isPinned || isTop ? 'card-gold' : ''}`}
        style={{
          opacity: isTooLate ? 0.68 : 1,
          borderColor: isTooLate ? 'rgba(251, 113, 133, 0.45)' : undefined,
        }}
      >
        {/* Header */}
        <div
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6, cursor: 'pointer' }}
          onClick={() => setExpandedId(isExpanded ? null : comp.id)}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {isTop && (
                <span className="patch-badge" style={{ background: 'rgba(245,196,81,0.28)', color: '#fef08a' }}>
                  🏆 最推
                </span>
              )}
              <span className={`tier-pill tier-${comp.tier}`}>{comp.tier}</span>
              <strong style={{ fontSize: 13, color: '#f8fafc' }}>{comp.name}</strong>
              {rec.variantSummary && rec.variantSummary.variantType !== 'standard' && (
                <span className="patch-badge variant-badge">
                  {rec.variantSummary.label}{rec.variantSummary.scoreDelta > 0 ? ` +${rec.variantSummary.scoreDelta}` : ''}
                </span>
              )}
              {rec.isPinned && <span className="patch-badge">★ 目前目標</span>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4, fontSize: 11 }}>
              <span
                style={{
                  color:
                    rec.windowStatus === 'spike_now'
                      ? '#34d399'
                      : rec.windowStatus === 'too_late'
                      ? '#fb7185'
                      : '#fde68a',
                  fontWeight: 700,
                }}
              >
                {rec.windowBadge}
              </span>
              <span style={{ color: '#94a3b8' }}>
                · 總分 <strong style={{ color: '#fde68a' }}>{rec.score}</strong>（過渡 {rec.transitionScore} / 終陣 {rec.endgameScore}）
              </span>
            </div>
          </div>
        </div>

        {/* Live Win Rate / Top4 / Avg Place */}
        <div className="stat-grid-row" style={{ marginTop: 7 }}>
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

        {/* Match Badges (Registered Units + Components) */}
        {(rec.matchedUnitNames.length > 0 || rec.matchedComponentCount > 0) && (
          <div style={{ marginTop: 5, fontSize: 11, color: '#cbd5e1', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {rec.matchedUnitNames.length > 0 && (
              <span>
                已登記棋子 <strong style={{ color: '#34d399' }}>{rec.matchedUnitNames.slice(0, 5).join('、')}</strong>
              </span>
            )}
            {rec.matchedComponentCount > 0 && (
              <span>
                散件契合：<strong style={{ color: '#22d3ee' }}>{rec.matchedComponentCount} 件</strong>
              </span>
            )}
          </div>
        )}

        {/* Active Variant Reasons & Holder Guidance */}
        {rec.variantSummary && rec.variantSummary.variantType !== 'standard' && (
          rec.variantSummary.fitReasons.length > 0 || rec.variantSummary.holderGuidance.length > 0
        ) && (
          <div className="variant-callout">
            {rec.variantSummary.holderGuidance.length > 0 && (
              <div><strong>攜帶者</strong>：{rec.variantSummary.holderGuidance.join('；')}</div>
            )}
            {rec.variantSummary.fitReasons.length > 0 && (
              <div>{rec.variantSummary.fitReasons.join('；')}</div>
            )}
          </div>
        )}

        {/* Current Level Action Guide */}
        <div
          style={{
            marginTop: 7,
            padding: '6px 8px',
            borderRadius: 8,
            background: isTooLate ? 'rgba(251, 113, 133, 0.12)' : 'rgba(15, 23, 42, 0.75)',
            borderLeft: `2px solid ${isTooLate ? '#fb7185' : '#f5c451'}`,
            fontSize: 11.5,
            color: '#e2e8f0',
          }}
        >
          <strong style={{ color: isTooLate ? '#fda4af' : '#f5c451' }}>
            Lv{currentLevel} 怎麼操作：
          </strong>
          {rec.actionNow}
        </div>

        {/* Expanded Details: Core Carries vs Support Units + Unlockables */}
        {isExpanded && (
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5 }}>
            {rec.variantSummary && (
              <div style={{ fontSize: 11, color: '#cbd5e1', padding: '5px 7px', borderRadius: 7, background: 'rgba(15, 23, 42, 0.55)' }}>
                <strong>目前變體</strong>：{rec.variantSummary.label}
                {rec.variantSummary.alternativeNotes.length > 0 && ` · ${rec.variantSummary.alternativeNotes[0]}`}
              </div>
            )}
            {/* Core Carries & Tank */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#fde68a', display: 'flex', alignItems: 'center', gap: 4 }}>
                <Crown size={12} /> 核心角色（主C／主坦與推薦裝）
              </div>
              {comp.builds.map((b) => (
                <div
                  key={b.championId}
                  style={{
                    padding: '5px 7px',
                    borderRadius: 7,
                    background: 'rgba(15, 23, 42, 0.65)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>
                      <strong style={{ color: b.roleLabel === '核心主坦' ? '#34d399' : '#fde68a' }}>
                        [{b.roleLabel}]
                      </strong>{' '}
                      <span className={`cost-${b.cost}`} style={{ fontWeight: 700 }}>
                        {b.cost}費 {b.championName}
                      </span>
                    </span>
                    <span style={{ fontSize: 10.5, color: '#94a3b8' }}>神裝均 #{b.avgPlace}</span>
                  </div>
                  <div style={{ fontSize: 11, color: '#cbd5e1' }}>裝備：{b.items.join(' ＋ ')}</div>
                </div>
              ))}
            </div>

            {/* Support / Synergy Units */}
            {comp.supportUnits.length > 0 && (
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 4, marginBottom: 3 }}>
                  <Users size={12} /> 副角／羈絆拼圖
                </div>
                <div className="chip-row">
                  {comp.supportUnits.map((u) => (
                    <span key={u.championId} className="chip" style={{ cursor: 'default', fontSize: 10.5 }}>
                      <span className={`cost-${u.cost}`}>{u.cost}費</span> {u.name}
                      {u.unlockable && <Unlock size={10} color="#a78bfa" />}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Unlockable Reminders if any unit in comp is unlockable */}
            {comp.units.some((u) => champMap.get(u)?.unlockable) && (
              <div style={{ background: 'rgba(167, 139, 250, 0.1)', border: '1px solid rgba(167, 139, 250, 0.28)', borderRadius: 8, padding: '6px 8px' }}>
                <div style={{ fontWeight: 700, color: '#ddd6fe', display: 'flex', alignItems: 'center', gap: 4, marginBottom: 3, fontSize: 11 }}>
                  <Shield size={11} /> 此陣容需解鎖英雄
                </div>
                {comp.units
                  .map((u) => champMap.get(u))
                  .filter((u): u is NonNullable<typeof u> => Boolean(u && u.unlockable))
                  .map((u) => (
                    <div key={u.id} style={{ fontSize: 10.5, color: '#e2e8f0' }}>
                      • <strong>{u.name}</strong>：
                      {u.unlock?.required_level ? `Lv${u.unlock.required_level}+ · ` : ''}
                      {u.unlock?.conditions.map((c) => c.description).join('；')}
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}

        {/* Primary CTA: Select Comp + Copy Riot Team Planner Code + Pin to Shop HUD */}
        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
          <button
            className={isTop || rec.isPinned ? 'btn-primary' : 'btn-secondary'}
            style={{ flex: 1 }}
            onClick={() => void handleSelectAndCopy(comp)}
          >
            {copiedId === comp.id ? (
              <>
                <Check size={13} /> 已複製代碼並釘選（可直接到遊戲貼上！）
              </>
            ) : (
              <>
                <Copy size={13} /> 選定此陣容（複製組建代碼＋商店亮金框）
              </>
            )}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="tab-body">
      <div className="scroll-pane">
        {/* Stage & Level & Component Control Card */}
        <div className="card">
          <div className="section-label">
            <span>1. 當前階段與等級（自動判斷 5／6／7／8／9 等啟動點）</span>
          </div>
          <div className="chip-row" style={{ marginBottom: 6 }}>
            {STAGES.map((st) => (
              <button
                key={st.num}
                className={`chip ${stageNum === st.num ? 'selected' : ''}`}
                onClick={() => onChangeStage(st.num)}
              >
                {st.label}
              </button>
            ))}
          </div>
          <div className="chip-row">
            {LEVELS.map((lv) => (
              <button
                key={lv}
                className={`chip ${currentLevel === lv ? 'cyan' : ''}`}
                onClick={() => onChangeLevel(lv)}
              >
                Lv{lv}
              </button>
            ))}
          </div>

          <div className="section-label" style={{ marginTop: 9 }}>
            <span>2. 手上散件（自動併入本機偵測裝備）</span>
            {selectedComponentIds.length > 0 && (
              <button
                onClick={onClearComponents}
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 11 }}
              >
                清除 ({selectedComponentIds.length})
              </button>
            )}
          </div>
          <div className="chip-row">
            {s19.catalog.components.map((comp) => (
              <button
                key={comp.id}
                className={`chip ${selectedComponentIds.includes(comp.id) ? 'selected' : ''}`}
                onClick={() => onToggleComponent(comp.id)}
              >
                {comp.short_name}
              </button>
            ))}
          </div>

          {detectedShopNames.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 11, color: '#94a3b8', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                本局已偵測卡池：<strong style={{ color: '#34d399' }}>{detectedShopNames.slice(0, 8).join('、')}</strong>
                {detectedShopNames.length > 8 ? ` 等 ${detectedShopNames.length} 隻` : ''}
              </span>
              <button className="icon-btn" onClick={onResetPool} title="開新局時清空本局累積卡池">
                <RotateCcw size={10} /> 新局
              </button>
            </div>
          )}

          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <input
              className="input-field"
              value={boardNote}
              onChange={(e) => setBoardNote(e.target.value)}
              placeholder="篩選英雄／陣容或補充盤面（如：阿璃、燼、5等）…"
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 7 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#cbd5e1', cursor: 'pointer' }}>
              <input type="checkbox" checked={hideTooLate} onChange={(e) => setHideTooLate(e.target.checked)} />
              <span>隱藏已過啟動點的陣容（{currentLevel ? `Lv${currentLevel} 過濾` : '等級未偵測'}）</span>
            </label>
            <div style={{ display: 'flex', gap: 5 }}>
              <button className="icon-btn" onClick={() => void onAskAiDirection(boardNote, true)} title="按需截圖問 AI">
                <Camera size={11} /> 問AI
              </button>
              <button className="icon-btn" onClick={() => void onAskAiDirection(boardNote, false)} title="文字問 AI 轉陣">
                <Sparkles size={11} /> AI分析
              </button>
            </div>
          </div>
        </div>

        {/* Full Gold PR & Economy Evaluation Card */}
        {goldEvaluation && <GoldPrCard
          evaluation={goldEvaluation}
          stageNum={stageNum}
          economyConfig={s19.rules.economy_benchmarks}
          onChangeRound={onChangeRound}
          onChangeGold={onChangeGold}
        />}

        {/* Hybrid Hero: Version A Flex Route Tree + Version C Vertical 4-Stage Roadmap */}
        {recommendationResult.routeTree && (
          <FlexRouteTreeCard routeTree={recommendationResult.routeTree} onSelectComp={onSelectComp} />
        )}

        {/* Next-Pick Board Data Advisor & Flexible Slam Items */}
        {recommendationResult.routeTree && (
          <NextPickPanel
            s19={s19}
            championStats={championStats}
            currentLevel={currentLevel}
            boardUnitIds={boardUnitIds}
            detection={detection}
            nextPicks={recommendationResult.routeTree.nextPicks}
            recommendedItems={recommendationResult.routeTree.recommendedItems}
            onAddBoardUnit={onAddBoardUnit}
            onRemoveBoardUnit={onRemoveBoardUnit}
            onClearBoardUnits={onClearBoardUnits}
          />
        )}

        {/* Expandable Local RAG Evidence Preview */}
        {ragResult && <RagEvidenceDrawer rag={ragResult} />}

        {/* Pivot Decision Prompt */}
        {showPivotBanner && pivot && (
          <div
            className="card"
            style={{
              borderColor: pivot.severity === 'urgent' ? '#fb7185' : '#22d3ee',
              background:
                pivot.severity === 'urgent'
                  ? 'linear-gradient(180deg, rgba(251,113,133,0.16), rgba(21,28,46,0.92))'
                  : 'linear-gradient(180deg, rgba(34,211,238,0.14), rgba(21,28,46,0.92))',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 12.5, color: pivot.severity === 'urgent' ? '#fda4af' : '#67e8f9' }}>
              {pivot.severity === 'urgent' ? <AlertTriangle size={14} /> : <ArrowRightLeft size={14} />}
              <span>{pivot.severity === 'urgent' ? '⚠️ 已過啟動點！建議立刻轉陣' : '🔄 要維持原陣，還是轉陣？'}</span>
            </div>
            <div style={{ fontSize: 11.5, color: '#e2e8f0', marginTop: 4 }}>{pivot.reason}</div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 7 }}>
              {pivot.alternatives.map((alt) => (
                <div
                  key={alt.comp.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.78)',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span className={`tier-pill tier-${alt.comp.tier}`}>{alt.comp.tier}</span>
                      <strong style={{ fontSize: 12 }}>{alt.comp.name}</strong>
                      <span style={{ fontSize: 10.5, color: '#34d399' }}>{alt.comp.activationLevel}等啟動</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: '#94a3b8' }}>
                      勝 {alt.comp.winRate}% · 前四 {alt.comp.top4Rate}% · 均 #{alt.comp.avgPlace}
                    </div>
                  </div>
                  <button className="btn-primary" style={{ padding: '5px 8px', fontSize: 11 }} onClick={() => void handleSelectAndCopy(alt.comp)}>
                    轉這套＋複製
                  </button>
                </div>
              ))}
            </div>

            <button
              className="btn-secondary"
              style={{ width: '100%', marginTop: 6, fontSize: 11 }}
              onClick={() =>
                setDismissedPivotId(`${pivot.currentComp.comp.id}-${pivot.alternatives[0]?.comp.id}-${currentLevel}`)
              }
            >
              維持原陣（{pivot.currentComp.comp.name}）
            </button>
          </div>
        )}

        {/* Ranked Recommendations List */}
        <div className="section-label" style={{ marginBottom: 0 }}>
          <span>即時排位定陣推薦（共 {visibleList.length} 套可選 · 點選展開核心／副角）</span>
        </div>

        {visibleList.map((rec, idx) => renderCompCard(rec, idx))}
      </div>
    </div>
  );
};
