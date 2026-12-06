import React, { useMemo, useState } from 'react';
import { Search, Sparkles, Unlock } from 'lucide-react';
import type { S19DataBundle } from '../types';
import { getPatchNotes } from '../../electron/patchNotes';
import { withActiveRuleText } from '../lib/ruleText';

interface ReferenceTabProps {
  s19: S19DataBundle;
}

type RefSubTab = 'items' | 'unlocks' | 'odds' | 'augments';

export const ReferenceTab: React.FC<ReferenceTabProps> = ({ s19 }) => {
  const [subTab, setSubTab] = useState<RefSubTab>('items');
  const [activeComponentId, setActiveComponentId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [costFilter, setCostFilter] = useState<number | null>(null);

  const { rulesPatch, reworks, levelEight } = getPatchNotes(s19.rules, s19.current.patch);
  const costOrder = s19.rules.shop.cost_order ?? [1, 2, 3, 4, 5];

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return s19.catalog.craftable_items.filter((item) => {
      if (activeComponentId && !item.components.includes(activeComponentId)) return false;
      if (q) {
        const text = `${item.name} ${item.component_names.join(' ')} ${reworks[item.id] || ''}`.toLowerCase();
        return text.includes(q);
      }
      return true;
    });
  }, [s19.catalog.craftable_items, activeComponentId, query, reworks]);

  const unlockableChampions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return s19.catalog.champions.filter((c) => {
      if (!c.unlockable) return false;
      if (costFilter !== null && c.cost !== costFilter) return false;
      if (!q) return true;
      const conds = c.unlock?.conditions.map((x) => x.description).join(' ') || '';
      return `${c.name} ${conds}`.toLowerCase().includes(q);
    });
  }, [s19.catalog.champions, costFilter, query]);

  const filteredAugments = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = s19.catalog.augments.filter((a) => {
      if (!q) return true;
      return `${a.name} ${a.description}`.toLowerCase().includes(q);
    });
    return list.slice(0, 60);
  }, [s19.catalog.augments, query]);

  return (
    <div className="tab-body">
      <div className="subtabs">
        <button className={`subtab ${subTab === 'items' ? 'active' : ''}`} onClick={() => setSubTab('items')}>
          裝備合成
        </button>
        <button className={`subtab ${subTab === 'unlocks' ? 'active' : ''}`} onClick={() => setSubTab('unlocks')}>
          解鎖（{s19.rules.set_mechanics.unlockables.unlockable_count}）
        </button>
        <button className={`subtab ${subTab === 'odds' ? 'active' : ''}`} onClick={() => setSubTab('odds')}>
          機率/回合
        </button>
        <button className={`subtab ${subTab === 'augments' ? 'active' : ''}`} onClick={() => setSubTab('augments')}>
          增幅查詢
        </button>
      </div>

      <div className="scroll-pane">
        {subTab !== 'odds' && (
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
                subTab === 'items'
                  ? '搜尋成裝或散件名稱（如：精進、藍Buff、反曲弓）'
                  : subTab === 'unlocks'
                  ? '搜尋解鎖英雄或條件（如：斯米奇、瑟菈紛、K/DA）'
                  : '搜尋官方增幅名稱或關鍵字…'
              }
            />
          </div>
        )}

        {subTab === 'items' && (
          <>
            <div className="chip-row">
              <button
                className={`chip ${activeComponentId === null ? 'selected' : ''}`}
                onClick={() => setActiveComponentId(null)}
              >
                全部（{s19.catalog.craftable_items.length}）
              </button>
              {s19.catalog.components.map((comp) => (
                <button
                  key={comp.id}
                  className={`chip ${activeComponentId === comp.id ? 'selected' : ''}`}
                  onClick={() => setActiveComponentId(activeComponentId === comp.id ? null : comp.id)}
                >
                  {comp.short_name}
                </button>
              ))}
            </div>

            {filteredItems.map((item) => {
              const reworkNote = reworks[item.id];
              return (
                <div key={item.id} className={`card ${reworkNote ? 'card-gold' : ''}`} style={{ padding: '8px 10px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: 12.5 }}>{item.name}</span>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>
                      {item.component_names[0]} + {item.component_names[1]}
                    </span>
                  </div>
                  {reworkNote && (
                    <div style={{ marginTop: 4, fontSize: 11, color: '#fde68a', display: 'flex', gap: 4 }}>
                      <Sparkles size={12} style={{ flexShrink: 0, marginTop: 2 }} />
                      <span>
                        <strong>{rulesPatch} 改動：</strong>
                        {reworkNote}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}

        {subTab === 'unlocks' && (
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

            <div className="card" style={{ fontSize: 11, color: '#cbd5e1', padding: '7px 9px' }}>
              解鎖後<strong>下一抽必出在商店最右格</strong>；若一直不買且盤面／備戰未持有，出現率會逐步降至 20%。
            </div>

            {unlockableChampions.map((champ) => (
              <div key={champ.id} className="card" style={{ padding: '8px 10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Unlock size={12} color="#a78bfa" />
                    <span className={`cost-${champ.cost}`} style={{ fontWeight: 700, fontSize: 12.5 }}>
                      {champ.cost}費 {champ.name}
                    </span>
                  </div>
                  {champ.unlock && champ.unlock.required_level > 0 && (
                    <span className="patch-badge">需 Lv{champ.unlock.required_level}+</span>
                  )}
                </div>
                <div style={{ marginTop: 4, fontSize: 11.5, color: '#e2e8f0' }}>
                  {champ.unlock?.conditions.map((cond, idx) => (
                    <div key={cond.name || idx}>• {cond.description}</div>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}

        {subTab === 'odds' && (
          <>
            <div className="card card-gold" style={{ fontSize: 11.5 }}>
              <strong style={{ color: '#fde68a' }}>{rulesPatch} 升級經驗</strong> · {levelEight}
            </div>

            <div className="card">
              <div className="section-label">商店費用機率 & 升等 XP</div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>等級</th>
                    {costOrder.map((cost) => <th key={cost} className={`cost-${cost}`}>{cost}費</th>)}
                    <th>升等XP</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(s19.rules.shop.slot_odds_percent_by_level).filter(([lv]) => Number(lv) >= 4).map(([lv, odds]) => {
                    const xp = s19.rules.experience.xp_to_next_level[lv];
                    return (
                      <tr key={lv}>
                        <td style={{ fontWeight: 700 }}>Lv{lv}</td>
                        {costOrder.map((cost, i) => (
                          <td key={cost}>{odds[i] === undefined ? '-' : `${odds[i]}%`}</td>
                        ))}
                        <td style={{ color: lv === '7' ? '#fb7185' : '#fde68a', fontWeight: 700 }}>
                          {xp ? `${xp}` : '-'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div style={{ marginTop: 6, fontSize: 11, color: '#94a3b8' }}>
                共享牌池：{Object.entries(s19.rules.shop.pool_copies_per_champion)
                  .map(([cost, count]) => `${cost}費 ${count} 張`).join('｜')}
              </div>
            </div>

            <div className="card">
              <div className="section-label">關鍵階段決策速查</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {s19.rules.stage_decision_guide.map((item) => (
                  <div key={item.stage} style={{ borderBottom: '1px solid rgba(148,163,184,0.14)', paddingBottom: 6 }}>
                    <div style={{ fontWeight: 700, color: '#f5c451', fontSize: 12 }}>{item.stage}</div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>先看：{withActiveRuleText(item.check, s19.rules)}</div>
                    <div style={{ fontSize: 11.5, color: '#e2e8f0', marginTop: 2 }}>{withActiveRuleText(item.action, s19.rules)}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="section-label">S{s19.current.set} 開局奇遇（{s19.catalog.encounters.length}）</div>
              <div className="chip-row">
                {s19.catalog.encounters.map((enc) => (
                  <span key={enc.id} className="chip" style={{ cursor: 'default' }}>
                    {enc.name}
                  </span>
                ))}
              </div>
            </div>
          </>
        )}

        {subTab === 'augments' && (
          <>
            <div style={{ fontSize: 11, color: '#94a3b8' }}>
              顯示前 {filteredAugments.length} 筆（共 {s19.catalog.augments.length} 個官方繁中增幅裝置）
            </div>
            {filteredAugments.map((aug) => (
              <div key={aug.id} className="card" style={{ padding: '8px 10px' }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, color: '#fde68a' }}>{aug.name}</div>
                <div style={{ fontSize: 11.5, color: '#cbd5e1', marginTop: 3 }}>{aug.description}</div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
