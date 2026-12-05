import React, { useState } from 'react';
import type { DetectedTraitSlot, MatchReadings, ReadingSource } from '../types';

const sourceLabels: Record<ReadingSource, string> = { auto: '自動', auto_recent: '上次自動', manual: '手動', unverified: '未偵測' };
const rounds = Array.from({ length: 7 }, (_, stage) =>
  Array.from({ length: stage === 0 ? 4 : 7 }, (_, round) => `${stage + 1}-${round + 1}`)
).flat();

function NumberReadingInput({ label, value, max, onChange }: {
  label: string;
  value: number | null;
  max: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input aria-label={label} type="number" inputMode="numeric" min={0} max={max}
      value={draft ?? value ?? ''} placeholder="未偵測"
      onFocus={() => setDraft(value == null ? '' : String(value))}
      onBlur={() => setDraft(null)}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const number = event.target.valueAsNumber;
        if (Number.isInteger(number) && number >= 0 && number <= max) onChange(number);
      }} />
  );
}

export function MatchStatusCard({
  readings, hp, goldPr, traits, itemsVisible, board, bench, children, onChangeRound, onChangeLevel, onChangeGold, onChangeHp,
}: {
  readings: MatchReadings;
  hp: number | null;
  goldPr: number | null;
  traits: DetectedTraitSlot[];
  itemsVisible: boolean;
  board: string;
  bench: string;
  children: React.ReactNode;
  onChangeRound: (round: string) => void;
  onChangeLevel: (level: number) => void;
  onChangeGold: (gold: number) => void;
  onChangeHp: (hp: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const rows: Array<[string, string | null, ReadingSource]> = [
    ['回合', readings.round.value, readings.round.source],
    ['等級', readings.level.value == null ? null : `Lv${readings.level.value}`, readings.level.source],
    ['金錢', readings.gold.value == null ? null : `${readings.gold.value}金${goldPr == null ? '' : ` · PR${goldPr}`}`, readings.gold.source],
    ['血量', hp == null ? null : `HP ${hp}`, hp == null ? 'unverified' : 'manual'],
    ['羈絆', traits.length ? traits.map((trait) => `${trait.count ?? '?'} ${trait.name}`).join('、')
      : itemsVisible ? '未顯示羈絆欄' : null, traits.length ? 'auto' : 'unverified'],
    ['上場', board || '尚未登記（3D 棋盤需點選快加）', 'manual'],
    ['備戰區', bench || '尚未登記', 'manual'],
  ];
  return (
    <section className="card card-gold match-status" aria-label="目前讀取狀態">
      <div className="match-heading">
        <strong>目前讀取狀態</strong>
        <button className="chip" onClick={() => setEditing((value) => !value)} aria-expanded={editing}>
          {editing ? '收起微調' : '微調'}
        </button>
      </div>
      <dl>
        {rows.map(([label, value, source]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value ?? '—'} <span className={`match-source match-source-${source}`}>{sourceLabels[source]}</span></dd>
          </div>
        ))}
      </dl>
      {editing && <div className="match-editor">
        <div className="chip-row">
          <label>回合 <select aria-label="修正回合" value={readings.round.value ?? ''} onChange={(event) => onChangeRound(event.target.value)}>
            <option value="" disabled>未偵測</option>
            {rounds.map((round) => <option key={round}>{round}</option>)}
          </select></label>
          <label>等級 <select aria-label="修正等級" value={readings.level.value ?? ''} onChange={(event) => onChangeLevel(Number(event.target.value))}>
            <option value="" disabled>未偵測</option>
            {Array.from({ length: 9 }, (_, index) => index + 2).map((level) => <option key={level} value={level}>Lv{level}</option>)}
          </select></label>
          <label>金錢 <NumberReadingInput label="修正金錢" value={readings.gold.value} max={199} onChange={onChangeGold} /></label>
          <label>血量 <NumberReadingInput label="修正血量" value={hp} max={100} onChange={onChangeHp} /></label>
        </div>
        <div className="chip-row" aria-label="血量快捷調整">
          {[100, 75, 50, 30].map((value) => <button key={value} className="chip" onClick={() => onChangeHp(value)}>{value}</button>)}
          {[-10, -5, 5].map((delta) => (
            <button key={delta} className="chip" disabled={hp == null} onClick={() => {
              if (hp != null) onChangeHp(Math.max(0, Math.min(100, hp + delta)));
            }}>{delta > 0 ? `+${delta}` : delta}</button>
          ))}
          {hp != null && <button className="chip" onClick={() => onChangeHp(null)}>清除血量</button>}
        </div>
      </div>}
      {children}
    </section>
  );
}
