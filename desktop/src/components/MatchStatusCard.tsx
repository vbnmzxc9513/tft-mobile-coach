import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { DetectedTraitSlot, MatchReadings, ReadingSource } from '../types';

const sourceLabels: Record<ReadingSource, string> = { auto: '自動', auto_recent: '上次自動', manual: '手動', inferred: '推論', unverified: '未偵測' };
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
  readings, goldPr, traits, itemsVisible, board, bench, traitSource, boardSource, benchSource, children,
  onRefresh, refreshing, refreshMessage, onChangeRound, onChangeLevel, onChangeGold, onChangeHp,
}: {
  readings: MatchReadings;
  goldPr: number | null;
  traits: DetectedTraitSlot[];
  itemsVisible: boolean;
  board: string;
  bench: string;
  boardSource?: ReadingSource;
  benchSource?: ReadingSource;
  traitSource?: ReadingSource;
  children: React.ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  refreshMessage?: string;
  onChangeRound: (round: string) => void;
  onChangeLevel: (level: number) => void;
  onChangeGold: (gold: number) => void;
  onChangeHp: (hp: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const hp = readings.hp?.value ?? null;
  const [now, setNow] = useState(() => Date.now());
  const hasTimedReadings = Object.values(readings).some((reading) => reading.observedAt != null);
  useEffect(() => {
    if (!hasTimedReadings) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasTimedReadings]);
  const rows: Array<[string, string | null, ReadingSource, number?]> = [
    ['回合', readings.round.value, readings.round.source, readings.round.observedAt],
    ['等級', readings.level.value == null ? null : `Lv${readings.level.value}`, readings.level.source, readings.level.observedAt],
    ['金錢', readings.gold.value == null ? null : `${readings.gold.value}金${goldPr == null ? '' : ` · PR${goldPr}`}`, readings.gold.source, readings.gold.observedAt],
    ['血量', hp == null ? null : `HP ${hp}`, readings.hp?.source ?? 'unverified', readings.hp?.observedAt],
    ['羈絆', traits.length ? traits.map((trait) => `${trait.count ?? '?'} ${trait.name}`).join('、')
      : itemsVisible ? '未顯示羈絆欄' : null, traitSource ?? (traits.length ? 'auto' : 'unverified')],
    ['上場', board || (boardSource === 'manual' ? '空' : null), boardSource ?? (board ? 'manual' : 'unverified')],
    ['備戰區', bench || (benchSource === 'manual' || benchSource === 'auto' ? '空' : null), benchSource ?? (bench ? 'manual' : 'unverified')],
  ];
  return (
    <section className="card card-gold match-status" aria-label="目前讀取狀態">
      <div className="match-heading">
        <strong>目前讀取狀態</strong>
        <div className="chip-row">
          {onRefresh && <button className="chip" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw size={11} /> {refreshing ? '更新中…' : '立即更新'}
          </button>}
          <button className="chip" onClick={() => setEditing((value) => !value)} aria-expanded={editing}>
            {editing ? '收起微調' : '微調'}
          </button>
        </div>
      </div>
      {refreshMessage && <small role="status">{refreshMessage}</small>}
      <dl>
        {rows.map(([label, value, source, observedAt]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value ?? '—'} <span className={`match-source match-source-${source}`}>{sourceLabels[source]}</span>
              {observedAt != null && <small className="match-reading-age">
                {Math.max(0, Math.floor((now - observedAt) / 1000))} 秒前
              </small>}
            </dd>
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
