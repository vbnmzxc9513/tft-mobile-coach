import React, { useMemo, useState } from 'react';
import { Camera, Check, Copy, Sparkles, Unlock } from 'lucide-react';
import type { CompGuide, S19DataBundle } from '../types';
import { getOverlayApi } from '../lib/bridge';

interface CompAdvisorTabProps {
  s19: S19DataBundle;
  selectedStage: string;
  selectedComponentIds: string[];
  onChangeStage: (stage: string) => void;
  onToggleComponent: (id: string) => void;
  onClearComponents: () => void;
  onAskAiDirection: (extraNote: string, withScreenshot: boolean) => Promise<void>;
}

const STAGES = [
  { key: '2', label: '階段 2（開局）' },
  { key: '3', label: '階段 3（中期）' },
  { key: '4', label: '階段 4（定陣）' },
  { key: '5', label: '階段 5+（上限）' },
];

export const CompAdvisorTab: React.FC<CompAdvisorTabProps> = ({
  s19,
  selectedStage,
  selectedComponentIds,
  onChangeStage,
  onToggleComponent,
  onClearComponents,
  onAskAiDirection,
}) => {
  const [boardNote, setBoardNote] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(s19.comps.comps[0]?.id ?? null);

  const champMap = useMemo(() => {
    const map = new Map(s19.catalog.champions.map((c) => [c.id, c]));
    return map;
  }, [s19.catalog.champions]);

  const stageKey = selectedStage.replace(/\D/g, '') || '2';

  const rankedComps = useMemo(() => {
    const selectedSet = new Set(selectedComponentIds);
    const keyword = boardNote.trim().toLowerCase();

    return s19.comps.comps
      .map((comp) => {
        const matchedComps = comp.key_components.filter((id) => selectedSet.has(id)).length;
        const unitNames = comp.core_units.map((id) => champMap.get(id)?.name || id);
        let keywordBonus = 0;
        if (keyword) {
          const hay = `${comp.name} ${comp.traits_summary} ${comp.style} ${comp.damage_type} ${unitNames.join(' ')}`.toLowerCase();
          const tokens = keyword.split(/[\s,，、/]+/).filter(Boolean);
          keywordBonus = tokens.filter((t) => hay.includes(t)).length * 2;
        }
        // Subtle stage guidance bonus (reroll favored early if stage 2; fast 9 if stage 4-5)
        let stageBonus = 0;
        if (stageKey === '2' && comp.style === '低費重抽') stageBonus = 0.5;
        if (stageKey === '5' && comp.style === '速9高上限') stageBonus = 0.5;

        const score = matchedComps * 2 + keywordBonus + stageBonus;
        const matchPct =
          selectedSet.size > 0
            ? Math.min(99, Math.round((matchedComps / Math.min(selectedSet.size, comp.key_components.length)) * 100))
            : null;
        return { comp, score, matchedComps, matchPct, unitNames };
      })
      .sort((a, b) => b.score - a.score);
  }, [s19.comps.comps, selectedComponentIds, boardNote, champMap, stageKey]);

  const handleCopyCode = async (comp: CompGuide) => {
    await getOverlayApi().copyText(comp.team_code);
    setCopiedId(comp.id);
    setTimeout(() => setCopiedId((prev) => (prev === comp.id ? null : prev)), 1800);
  };

  return (
    <div className="tab-body">
      <div className="scroll-pane">
        <div className="card">
          <div className="section-label">
            <span>1. 目前階段</span>
          </div>
          <div className="chip-row">
            {STAGES.map((st) => (
              <button
                key={st.key}
                className={`chip ${selectedStage === st.label ? 'selected' : ''}`}
                onClick={() => onChangeStage(st.label)}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="section-label" style={{ marginTop: 10 }}>
            <span>2. 手上散件（點選即時篩選定陣）</span>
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
            {s19.catalog.components.map((comp) => {
              const active = selectedComponentIds.includes(comp.id);
              return (
                <button
                  key={comp.id}
                  className={`chip ${active ? 'selected' : ''}`}
                  onClick={() => onToggleComponent(comp.id)}
                >
                  {comp.short_name}
                </button>
              );
            })}
          </div>

          <div className="section-label" style={{ marginTop: 10 }}>
            <span>3. 補充目前盤面／來牌（選填）</span>
          </div>
          <input
            className="input-field"
            value={boardNote}
            onChange={(e) => setBoardNote(e.target.value)}
            placeholder="例如：妮可 2 星、開 3 K/DA、連勝 85 血、古典開局…"
          />

          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <button
              className="btn-primary"
              style={{ flex: 1 }}
              onClick={() => void onAskAiDirection(boardNote, true)}
            >
              <Camera size={13} /> 截圖＋AI 定陣
            </button>
            <button
              className="btn-secondary"
              style={{ flex: 1 }}
              onClick={() => void onAskAiDirection(boardNote, false)}
            >
              <Sparkles size={13} /> 文字問 AI 定陣
            </button>
          </div>
        </div>

        <div className="section-label" style={{ marginBottom: 0 }}>
          <span>S19 19.1 推薦定陣選項（依條件排序）</span>
          <span style={{ color: '#64748b', fontWeight: 500 }}>開季參考</span>
        </div>

        {rankedComps.map(({ comp, matchPct, unitNames }) => {
          const isOpen = expandedId === comp.id;
          const stageAdvice = comp.stage_plan[stageKey] || comp.stage_plan['2'];
          return (
            <div key={comp.id} className={`card ${matchPct && matchPct >= 60 ? 'card-gold' : ''}`}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6, cursor: 'pointer' }}
                onClick={() => setExpandedId(isOpen ? null : comp.id)}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#f8fafc' }}>{comp.name}</div>
                  <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                    {comp.style} · {comp.damage_type} · 難度：{comp.difficulty}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  {matchPct !== null && (
                    <span className="patch-badge" style={{ color: '#22d3ee', borderColor: 'rgba(34,211,238,0.45)', background: 'rgba(34,211,238,0.12)' }}>
                      散件匹配 {matchPct}%
                    </span>
                  )}
                </div>
              </div>

              <div
                style={{
                  marginTop: 7,
                  padding: '6px 8px',
                  borderRadius: 8,
                  background: 'rgba(15, 23, 42, 0.72)',
                  borderLeft: '2px solid #f5c451',
                  fontSize: 11.5,
                  color: '#e2e8f0',
                }}
              >
                <strong style={{ color: '#f5c451' }}>{selectedStage} 重點：</strong>
                {stageAdvice}
              </div>

              {isOpen && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 7, fontSize: 11.5 }}>
                  <div style={{ color: '#cbd5e1' }}>
                    <strong style={{ color: '#94a3b8' }}>羈絆：</strong>
                    {comp.traits_summary}
                  </div>
                  <div style={{ color: '#cbd5e1' }}>
                    <strong style={{ color: '#94a3b8' }}>核心英雄：</strong>
                    {unitNames.join('、')}
                  </div>

                  {comp.carries.map((c) => (
                    <div key={c.champion_id} style={{ color: '#e2e8f0' }}>
                      <strong style={{ color: '#fde68a' }}>
                        {champMap.get(c.champion_id)?.name || c.champion_id}（{c.role}）：
                      </strong>
                      {c.bis_items.join(' + ')}
                    </div>
                  ))}
                  {comp.tanks.map((t) => (
                    <div key={t.champion_id} style={{ color: '#e2e8f0' }}>
                      <strong style={{ color: '#34d399' }}>
                        {champMap.get(t.champion_id)?.name || t.champion_id}（{t.role}）：
                      </strong>
                      {t.bis_items.join(' + ')}
                    </div>
                  ))}

                  {comp.unlock_targets.length > 0 && (
                    <div style={{ background: 'rgba(167, 139, 250, 0.1)', border: '1px solid rgba(167, 139, 250, 0.28)', borderRadius: 8, padding: '6px 8px' }}>
                      <div style={{ fontWeight: 700, color: '#ddd6fe', display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                        <Unlock size={12} /> 關鍵解鎖英雄條件
                      </div>
                      {comp.unlock_targets.map((uid) => {
                        const unit = champMap.get(uid);
                        const conds = unit?.unlock?.conditions.map((x) => x.description).join('；') || '見局內任務';
                        const lv = unit?.unlock?.required_level ? `Lv${unit.unlock.required_level}+ · ` : '';
                        return (
                          <div key={uid} style={{ fontSize: 11, color: '#e2e8f0', marginBottom: 2 }}>
                            • <strong>{unit?.name || uid}</strong>：{lv}{conds}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                    <button className="btn-secondary" style={{ flex: 1 }} onClick={() => void handleCopyCode(comp)}>
                      {copiedId === comp.id ? (
                        <>
                          <Check size={12} color="#34d399" /> 已複製隊伍代碼
                        </>
                      ) : (
                        <>
                          <Copy size={12} /> 複製隊伍規劃器代碼
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        <div style={{ fontSize: 10.5, color: '#64748b', lineHeight: 1.4 }}>{s19.comps.note}</div>
      </div>
    </div>
  );
};
