import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, GitBranch, Sparkles, Star } from 'lucide-react';
import type { LiveCompStat } from '../types';
import type { FlexRouteBranch, FlexRouteTreeSummary } from '../lib/scoringEngine';
import { getOverlayApi } from '../lib/bridge';

interface FlexRouteTreeCardProps {
  routeTree: FlexRouteTreeSummary;
  onSelectComp: (comp: LiveCompStat) => Promise<void>;
}

const BRANCH_ACCENTS = ['#f5c451', '#22d3ee', '#34d399'];

export const FlexRouteTreeCard: React.FC<FlexRouteTreeCardProps> = ({ routeTree, onSelectComp }) => {
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const [showRoadmap, setShowRoadmap] = useState<boolean>(true);
  const [copiedCodeKey, setCopiedCodeKey] = useState<string | null>(null);

  const pinnedBranchId = routeTree.branches.find((b) => b.isPinned)?.comp.id ?? null;
  useEffect(() => {
    if (pinnedBranchId) {
      setSelectedBranchId(pinnedBranchId);
    }
  }, [pinnedBranchId]);

  const activeBranch: FlexRouteBranch =
    routeTree.branches.find((b) => b.comp.id === selectedBranchId) || routeTree.branches[0];

  const trans = activeBranch.transitionBoard;

  const copyCode = async (code: string, key: string, compToPin?: LiveCompStat) => {
    await getOverlayApi().copyText(code);
    if (compToPin) {
      await onSelectComp(compToPin);
    }
    setCopiedCodeKey(key);
    setTimeout(() => setCopiedCodeKey((prev) => (prev === key ? null : prev)), 2200);
  };

  return (
    <div className="card card-gold">
      {/* Header */}
      <div className="section-label" style={{ marginBottom: 6 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#fde68a' }}>
          <GitBranch size={13} /> 彈性過渡 → 多路線終陣分支
        </span>
        <span className="patch-badge" style={{ fontSize: 10 }}>
          {routeTree.stageWeights.label}
        </span>
      </div>

      {/* Top Node: Flexible Current Transition Core (Version A Top Box) */}
      <div
        style={{
          padding: '8px 10px',
          borderRadius: 10,
          background: 'rgba(15, 23, 42, 0.82)',
          border: '1px solid rgba(34, 211, 238, 0.45)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <strong style={{ fontSize: 12, color: '#67e8f9' }}>
              目前 Lv{trans.targetLevel} 過渡核心
            </strong>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                padding: '1px 6px',
                borderRadius: 999,
                background: 'rgba(34, 211, 238, 0.16)',
                color: '#67e8f9',
                border: '1px solid rgba(34, 211, 238, 0.4)',
              }}
            >
              過渡分 {activeBranch.transitionScore}
            </span>
            <span style={{ fontSize: 10.5, color: '#94a3b8' }}>轉陣順暢 {trans.smoothnessPct}%</span>
          </div>
          <button
            className="icon-btn"
            style={{ fontSize: 10.5 }}
            onClick={() => void copyCode(trans.transitionTeamCode, `trans-${activeBranch.comp.id}`)}
            title="複製目前過渡陣容組建代碼"
          >
            {copiedCodeKey === `trans-${activeBranch.comp.id}` ? (
              <>
                <Check size={10} color="#34d399" /> 已複製過渡
              </>
            ) : (
              <>
                <Copy size={10} /> 複製過渡
              </>
            )}
          </button>
        </div>

        <div className="chip-row" style={{ marginTop: 6 }}>
          {trans.units.map((u) => (
            <span
              key={u.championId}
              className="chip"
              style={{
                cursor: 'default',
                fontSize: 10.5,
                padding: '3px 7px',
                borderColor: u.owned
                  ? 'rgba(52, 211, 153, 0.65)'
                  : u.roleTag === '主C打工'
                  ? 'rgba(245, 196, 81, 0.55)'
                  : undefined,
                background: u.owned ? 'rgba(52, 211, 153, 0.14)' : undefined,
              }}
            >
              {u.owned && <span style={{ color: '#34d399', fontWeight: 800 }}>✓</span>}
              <span className={`cost-${u.cost}`} style={{ fontWeight: 700 }}>
                {u.name}
              </span>
              <span style={{ fontSize: 9.5, color: '#94a3b8' }}>({u.roleTag})</span>
            </span>
          ))}
        </div>

        <div style={{ marginTop: 5, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 10.5 }}>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {trans.activeTraits.slice(0, 3).map((t) => (
              <span key={t.name} className="patch-badge" style={{ fontSize: 9.5 }}>
                {t.count} {t.name}
              </span>
            ))}
          </div>
          <span style={{ color: '#cbd5e1' }}>打工：{trans.holderSummary}</span>
        </div>
      </div>

      {/* Branching Connector Tree to Top 3 Viable Endgame Routes (Version A Branches) */}
      <div style={{ marginTop: 6, paddingLeft: 12, borderLeft: '2px solid rgba(245, 196, 81, 0.45)', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {routeTree.branches.map((branch, idx) => {
          const accent = BRANCH_ACCENTS[idx] || '#94a3b8';
          const isSelected = branch.comp.id === activeBranch.comp.id;
          return (
            <div
              key={branch.comp.id}
              onClick={() => {
                setSelectedBranchId(branch.comp.id);
                setShowRoadmap(true);
              }}
              style={{
                position: 'relative',
                padding: '7px 9px',
                borderRadius: 9,
                cursor: 'pointer',
                background: isSelected ? `${accent}1a` : 'rgba(15, 23, 42, 0.65)',
                border: `1px solid ${isSelected ? accent : 'rgba(148, 163, 184, 0.22)'}`,
                transition: 'border-color 0.15s ease, background 0.15s ease',
              }}
            >
              {/* Horizontal branch connector nub */}
              <span
                style={{
                  position: 'absolute',
                  left: -13,
                  top: 15,
                  width: 11,
                  height: 2,
                  background: accent,
                }}
              />

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', minWidth: 0 }}>
                  <span className={`tier-pill tier-${branch.comp.tier}`}>{branch.comp.tier}</span>
                  <strong style={{ fontSize: 12, color: '#f8fafc' }}>{branch.comp.name}</strong>
                  <span style={{ fontSize: 10, color: accent, fontWeight: 700 }}>
                    {branch.comp.activationLevel}等啟動
                  </span>
                  {branch.isPinned && <span className="patch-badge">★ 鎖定</span>}
                </div>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 800,
                    padding: '1px 7px',
                    borderRadius: 999,
                    background: `${accent}22`,
                    color: accent,
                    border: `1px solid ${accent}88`,
                    whiteSpace: 'nowrap',
                  }}
                >
                  總分 {branch.totalScore}
                </span>
              </div>

              <div style={{ marginTop: 3, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 10.5, color: '#cbd5e1' }}>
                <span>
                  均 <strong style={{ color: '#fde68a' }}>#{branch.comp.avgPlace.toFixed(2)}</strong> · 吃雞{' '}
                  <strong style={{ color: '#22d3ee' }}>{branch.comp.winRate}%</strong> · 前四{' '}
                  <strong style={{ color: '#34d399' }}>{branch.comp.top4Rate}%</strong>
                </span>
                <span style={{ fontSize: 10, color: '#94a3b8' }}>
                  過渡 {branch.transitionScore} / 終陣 {branch.endgameScore}
                </span>
              </div>

              {isSelected && (
                <div style={{ marginTop: 6, display: 'flex', gap: 6 }}>
                  <button
                    className="btn-primary"
                    style={{ flex: 1, padding: '5px 8px', fontSize: 11 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      void copyCode(branch.comp.teamCode, `final-${branch.comp.id}`, branch.comp);
                    }}
                  >
                    {copiedCodeKey === `final-${branch.comp.id}` ? (
                      <>
                        <Check size={12} /> 已複製終陣代碼並鎖定（回遊戲 Ctrl+V）
                      </>
                    ) : (
                      <>
                        <Copy size={12} /> 鎖定此路線＋複製終陣代碼
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Expandable Version C Vertical 4-Stage Visual Roadmap Timeline */}
      <div style={{ marginTop: 9, borderTop: '1px solid rgba(148, 163, 184, 0.18)', paddingTop: 8 }}>
        <button
          onClick={() => setShowRoadmap((v) => !v)}
          style={{
            width: '100%',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            background: 'none',
            border: 'none',
            color: '#fde68a',
            cursor: 'pointer',
            padding: 0,
            fontSize: 11.5,
            fontWeight: 700,
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Sparkles size={12} /> 整局升級 Roadmap：「{activeBranch.comp.name}」（階段 2 → 5）
          </span>
          {showRoadmap ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>

        {showRoadmap && (
          <div style={{ marginTop: 8, paddingLeft: 14, borderLeft: '2px solid rgba(34, 211, 238, 0.35)', display: 'flex', flexDirection: 'column', gap: 7 }}>
            {activeBranch.roadmap.map((node) => {
              const dotColor = node.isCurrent
                ? '#f5c451'
                : node.isSpikeStage
                ? '#34d399'
                : '#475569';
              return (
                <div
                  key={node.stage}
                  style={{
                    position: 'relative',
                    padding: '6px 8px',
                    borderRadius: 8,
                    background: node.isCurrent
                      ? 'rgba(245, 196, 81, 0.13)'
                      : node.isSpikeStage
                      ? 'rgba(52, 211, 153, 0.08)'
                      : 'rgba(15, 23, 42, 0.6)',
                    border: node.isCurrent
                      ? '1px solid rgba(245, 196, 81, 0.6)'
                      : node.isSpikeStage
                      ? '1px solid rgba(52, 211, 153, 0.4)'
                      : '1px solid rgba(148, 163, 184, 0.16)',
                  }}
                >
                  {/* Timeline Node Marker */}
                  <span
                    style={{
                      position: 'absolute',
                      left: -21,
                      top: 9,
                      width: 12,
                      height: 12,
                      borderRadius: '50%',
                      background: dotColor,
                      border: '2px solid #0b0f1b',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {node.isSpikeStage && <Star size={7} color="#0b0f1b" fill="#0b0f1b" />}
                  </span>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: node.isCurrent ? '#fde68a' : node.isSpikeStage ? '#34d399' : '#e2e8f0' }}>
                      {node.stageLabel}
                      {node.isCurrent && ' · 現在'}
                      {node.isSpikeStage && ' ★ 啟動'}
                    </span>
                    <span style={{ fontSize: 10, color: '#94a3b8' }}>
                      {node.targetLevelLabel} · {node.targetGoldLabel}
                    </span>
                  </div>

                  <div style={{ fontSize: 11, color: '#f8fafc', marginTop: 3, fontWeight: 600 }}>
                    {node.headline}
                  </div>

                  {node.keyUnits.length > 0 && (
                    <div className="chip-row" style={{ marginTop: 4 }}>
                      {node.keyUnits.map((u) => (
                        <span
                          key={`${node.stage}-${u.championId}`}
                          className="chip"
                          style={{ cursor: 'default', fontSize: 10, padding: '1px 6px' }}
                        >
                          <span className={`cost-${u.cost}`} style={{ fontWeight: 700 }}>
                            {u.name}
                          </span>
                          {u.tag && <span style={{ color: '#94a3b8' }}>({u.tag})</span>}
                        </span>
                      ))}
                    </div>
                  )}

                  {node.unlockReminders.map((rem, idx) => (
                    <div key={idx} style={{ fontSize: 10, color: '#ddd6fe', marginTop: 3 }}>
                      {rem}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
