import React, { useMemo, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { LiveDetectionFrame, LiveStatsBundle, S19DataBundle } from '../types';
import { countUnits } from '../lib/lockedPlanEngine';
import { getUnlockUnitName } from '../lib/unlockState';

interface BoardUnitEditorProps {
  s19: S19DataBundle;
  championStats?: LiveStatsBundle['champions'];
  boardUnitIds: string[];
  benchUnitIds?: string[];
  detection: LiveDetectionFrame | null;
  onAddBoardUnit: (championId: string) => void;
  onRemoveBoardUnit: (championId: string) => void;
  onAddBenchUnit?: (championId: string) => void;
  onRemoveBenchUnit?: (championId: string) => void;
}

function ChampionPortrait({ url, name }: { url?: string; name: string }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <span className="roster-portrait" aria-hidden="true">
      <span>{name.slice(0, 2)}</span>
      {url && failedUrl !== url && (
        <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />
      )}
    </span>
  );
}

export const BoardUnitEditor: React.FC<BoardUnitEditorProps> = ({
  s19, championStats, boardUnitIds, benchUnitIds = [], detection,
  onAddBoardUnit, onRemoveBoardUnit, onAddBenchUnit, onRemoveBenchUnit,
}) => {
  const [target, setTarget] = useState<'board' | 'bench'>(onAddBenchUnit ? 'bench' : 'board');
  const [costFilter, setCostFilter] = useState<number | null>(null);
  const [unitSearch, setUnitSearch] = useState('');
  const picker = useRef<HTMLDivElement>(null);
  const bench = target === 'bench' && Boolean(onAddBenchUnit);
  const counts = countUnits(bench ? benchUnitIds : boardUnitIds);
  const { units, byId, costs } = useMemo(() => {
    const units = s19.catalog.champions.map((unit) => ({
      ...unit,
      label: getUnlockUnitName(unit, s19.rules),
      portraitUrl: championStats?.[unit.id]?.imageUrl,
    })).sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name, 'zh-Hant'));
    return {
      units,
      byId: new Map(units.map((unit) => [unit.id, unit])),
      costs: [...new Set(units.map((unit) => unit.cost))],
    };
  }, [s19.catalog.champions, s19.rules, championStats]);
  const query = unitSearch.trim().toLowerCase();
  const add = (id: string) => {
    if (bench) onAddBenchUnit?.(id);
    else onAddBoardUnit(id);
  };
  const remove = (id: string) => {
    if (bench) onRemoveBenchUnit?.(id);
    else onRemoveBoardUnit(id);
  };
  const matches = units.filter((unit) => (costFilter === null || unit.cost === costFilter) &&
    (!query || unit.label.toLowerCase().includes(query) || unit.id.toLowerCase().includes(query)));
  const availableMatches = matches.filter((unit) => bench || !counts.has(unit.id));
  const shop = (detection?.shop ?? []).filter((slot) => slot.championId && (bench || !counts.has(slot.championId)));
  const scrollToTop = () => { if (picker.current) picker.current.scrollTop = 0; };

  return (
    <div className="match-editor roster-editor">
      {onAddBenchUnit && (
        <div className="chip-row" role="group" aria-label="登記位置">
          <button className={`chip ${!bench ? 'selected' : ''}`} onClick={() => setTarget('board')} aria-pressed={!bench}>上場</button>
          <button className={`chip ${bench ? 'selected' : ''}`} onClick={() => setTarget('bench')} aria-pressed={bench}>備戰區</button>
        </div>
      )}
      <div className="roster-registered" role="group" aria-label={bench ? '已登記備戰區棋子' : '已登記上場棋子'}>
        {!counts.size && <small>尚無已確認棋子</small>}
        {[...counts].map(([id, count]) => {
          const unit = byId.get(id);
          const label = unit?.label ?? id;
          return (
            <button key={id} className="chip selected" onClick={() => remove(id)}
              aria-label={`移除一張${label}${bench ? `，目前 ${count} 張` : ''}`}>
              <ChampionPortrait url={unit?.portraitUrl} name={unit?.name ?? label} />
              {label}{bench && ` ×${count}`} <X size={12} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <input className="input-field" aria-label="搜尋棋子" placeholder="搜尋英雄"
        value={unitSearch} onChange={(event) => { setUnitSearch(event.target.value); scrollToTop(); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && query && availableMatches.length === 1) {
            event.preventDefault();
            add(availableMatches[0].id);
          }
        }} />
      <div className="chip-row" role="group" aria-label="英雄費用">
        {[null, ...costs].map((cost) => (
          <button key={cost ?? 'all'} className="chip" aria-pressed={costFilter === cost}
            aria-label={cost === null ? '全部費用' : `${cost} 費`}
            onClick={() => { setCostFilter(cost); scrollToTop(); }}>
            {cost === null ? '全部' : <span className={`cost-${cost}`}>{cost} 費</span>}
          </button>
        ))}
      </div>
      {!query && costFilter === null && shop.length > 0 && <div className="roster-shop">
        <small>商店快捷登記</small>
        <div className="chip-row">
          {shop.map(({ slot, championId, name }) => championId && (
            <button key={slot} className="chip" onClick={() => add(championId)}>
              <Plus size={10} aria-hidden="true" /> {byId.get(championId)?.label ?? name}（{slot + 1}）
            </button>
          ))}
        </div>
      </div>}
      <div className="roster-picker" ref={picker}>
        {matches.length === 0 && <small>找不到符合的英雄</small>}
        {costs.map((cost) => {
          const group = matches.filter((unit) => unit.cost === cost);
          if (!group.length) return null;
          return (
            <section key={cost} className="roster-cost-group" aria-label={`${cost} 費英雄`}>
              <strong className={`cost-${cost}`}>{cost} 費</strong>
              <div className="roster-grid">
                {group.map((unit) => {
                  const count = counts.get(unit.id) ?? 0;
                  const onBoard = !bench && count > 0;
                  return (
                    <button key={unit.id} className="roster-unit" disabled={onBoard} data-cost={unit.cost}
                      aria-label={onBoard ? `${unit.label}已上場` : `登記${unit.label}${bench ? '到備戰區' : '上場'}`}
                      onClick={() => add(unit.id)}>
                      <ChampionPortrait url={unit.portraitUrl} name={unit.name} />
                      <span className="roster-unit-name">{unit.name}</span>
                      {unit.label !== unit.name && <span className="roster-unit-variant">{unit.label.slice(0, -unit.name.length).trim()}</span>}
                      {count > 0 && <span className="roster-unit-count">{bench ? `×${count}` : '已上場'}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};
