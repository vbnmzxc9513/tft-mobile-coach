import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { LiveDetectionFrame, S19DataBundle } from '../types';
import { countUnits } from '../lib/lockedPlanEngine';

interface BoardUnitEditorProps {
  s19: S19DataBundle;
  boardUnitIds: string[];
  benchUnitIds?: string[];
  detection: LiveDetectionFrame | null;
  onAddBoardUnit: (championId: string) => void;
  onRemoveBoardUnit: (championId: string) => void;
  onAddBenchUnit?: (championId: string) => void;
  onRemoveBenchUnit?: (championId: string) => void;
}

export const BoardUnitEditor: React.FC<BoardUnitEditorProps> = ({
  s19, boardUnitIds, benchUnitIds = [], detection, onAddBoardUnit, onRemoveBoardUnit, onAddBenchUnit, onRemoveBenchUnit,
}) => {
  const [target, setTarget] = useState<'board' | 'bench'>('board');
  const [unitSearch, setUnitSearch] = useState('');
  const bench = target === 'bench' && Boolean(onAddBenchUnit);
  const counts = countUnits(bench ? benchUnitIds : boardUnitIds);
  const names = new Map(s19.catalog.champions.map((unit) => [unit.id, unit.name]));
  const query = unitSearch.trim().toLowerCase();
  const canAdd = (id: string) => bench || !counts.has(id);
  const add = (id: string) => {
    if (bench) onAddBenchUnit?.(id);
    else onAddBoardUnit(id);
  };
  const remove = (id: string) => {
    if (bench) onRemoveBenchUnit?.(id);
    else onRemoveBoardUnit(id);
  };
  const matches = query ? s19.catalog.champions
    .filter((unit) => canAdd(unit.id) && (unit.name.toLowerCase().includes(query) || unit.id.toLowerCase().includes(query)))
    .slice(0, 6) : [];
  const shop = (detection?.shop ?? []).filter((slot) => slot.championId && canAdd(slot.championId));

  return (
    <div className="match-editor">
      {onAddBenchUnit && (
        <div className="chip-row" aria-label="加入位置">
          <button className={`chip ${!bench ? 'selected' : ''}`} onClick={() => setTarget('board')} aria-pressed={!bench}>上場</button>
          <button className={`chip ${bench ? 'selected' : ''}`} onClick={() => setTarget('bench')} aria-pressed={bench}>備戰區</button>
        </div>
      )}
      {counts.size > 0 && <div className="chip-row">
        {[...counts].map(([id, count]) => (
          <button key={id} className="chip selected" onClick={() => remove(id)} aria-label={`移除一張${names.get(id) ?? id}`}>
            {names.get(id) ?? id}{bench && `×${count}`} <X size={10} />
          </button>
        ))}
      </div>}
      <input className="input-field" aria-label="搜尋棋子" placeholder="搜尋棋子"
        value={unitSearch} onChange={(event) => setUnitSearch(event.target.value)} />
      {matches.length > 0 && <div className="chip-row">
        {matches.map((unit) => (
          <button key={unit.id} className="chip cyan" onClick={() => { add(unit.id); setUnitSearch(''); }}>
            <Plus size={10} /> {unit.name}
          </button>
        ))}
      </div>}
      {!query && shop.length > 0 && <div className="chip-row">
        {shop.map((slot) => (
          <button key={slot.slot} className="chip" onClick={() => { if (slot.championId) add(slot.championId); }}>
            <Plus size={10} /> {slot.name}（{slot.slot + 1}）
          </button>
        ))}
      </div>}
    </div>
  );
};
