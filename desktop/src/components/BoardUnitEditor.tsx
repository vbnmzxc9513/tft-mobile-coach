import React, { useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { LiveDetectionFrame, S19DataBundle } from '../types';

interface BoardUnitEditorProps {
  s19: S19DataBundle;
  boardUnitIds: string[];
  detection: LiveDetectionFrame | null;
  onAddBoardUnit: (championId: string) => void;
  onRemoveBoardUnit: (championId: string) => void;
}

export const BoardUnitEditor: React.FC<BoardUnitEditorProps> = ({
  s19,
  boardUnitIds,
  detection,
  onAddBoardUnit,
  onRemoveBoardUnit,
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

  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 10.5, color: '#94a3b8', marginBottom: 4 }}>
        登記目前上場棋子，點棋子名稱可移除。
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
  );
};
