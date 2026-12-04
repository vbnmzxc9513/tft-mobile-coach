import React from 'react';
import { Coins, Minus, Plus } from 'lucide-react';
import type { EconomyBenchmarksConfig } from '../types';
import { getActiveBenchmarks, GoldPrEvaluation } from '../lib/economyEngine';

interface GoldPrCardProps {
  evaluation: GoldPrEvaluation;
  stageNum: number;
  economyConfig?: EconomyBenchmarksConfig;
  compact?: boolean;
  onChangeRound: (round: string) => void;
  onChangeGold: (gold: number) => void;
}

const QUICK_GOLDS = [10, 20, 30, 40, 50, 70];

export const GoldPrCard: React.FC<GoldPrCardProps> = ({
  evaluation,
  stageNum,
  economyConfig,
  compact = false,
  onChangeRound,
  onChangeGold,
}) => {
  const stageRounds = getActiveBenchmarks(economyConfig).filter((b) => b.stage === stageNum);

  return (
    <div
      className="card"
      style={{
        borderColor: `${evaluation.statusColor}66`,
        background: `linear-gradient(180deg, ${evaluation.statusColor}16, rgba(21, 28, 46, 0.88))`,
      }}
    >
      {/* Header with Gold PR Pill */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Coins size={14} color={evaluation.statusColor} />
          <strong style={{ fontSize: 12.5 }}>經濟健康度（{evaluation.round}）</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              fontSize: 12,
              fontWeight: 800,
              padding: '2px 8px',
              borderRadius: 999,
              background: `${evaluation.statusColor}26`,
              border: `1px solid ${evaluation.statusColor}`,
              color: evaluation.statusColor,
            }}
          >
            PR {evaluation.pr}
          </span>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: evaluation.statusColor }}>
            {evaluation.verdictLabel}
          </span>
        </div>
      </div>

      {/* PR Progress Meter */}
      <div
        style={{
          marginTop: 7,
          height: 6,
          borderRadius: 999,
          background: 'rgba(15, 23, 42, 0.85)',
          overflow: 'hidden',
          border: '1px solid rgba(148,163,184,0.2)',
        }}
      >
        <div
          style={{
            width: `${evaluation.pr}%`,
            height: '100%',
            background: `linear-gradient(90deg, #fb7185 0%, #fb923c 28%, #22d3ee 55%, #34d399 78%, #f5c451 100%)`,
            transition: 'width 0.2s ease',
          }}
        />
      </div>

      {/* Round & Gold Quick Controls */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          marginTop: 8,
          flexWrap: 'wrap',
        }}
      >
        <div className="chip-row">
          {stageRounds.map((b) => (
            <button
              key={b.round}
              className={`chip ${evaluation.round === b.round ? 'selected' : ''}`}
              style={{ padding: '2px 7px', fontSize: 10.5 }}
              onClick={() => onChangeRound(b.round)}
            >
              {b.round}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="icon-btn"
            onClick={() => onChangeGold(Math.max(0, evaluation.gold - 5))}
            title="-5 金"
          >
            <Minus size={11} />5
          </button>
          <input
            type="number"
            min={0}
            max={200}
            value={evaluation.gold}
            onChange={(e) => onChangeGold(Math.max(0, Math.min(200, Number(e.target.value) || 0)))}
            className="input-field"
            style={{ width: 56, padding: '3px 6px', textAlign: 'center', fontWeight: 700, color: '#fde68a' }}
          />
          <span style={{ fontSize: 11, color: '#94a3b8' }}>金</span>
          <button
            className="icon-btn"
            onClick={() => onChangeGold(Math.min(200, evaluation.gold + 5))}
            title="+5 金"
          >
            <Plus size={11} />5
          </button>
        </div>
      </div>

      {!compact && (
        <div className="chip-row" style={{ marginTop: 6 }}>
          {QUICK_GOLDS.map((g) => (
            <button
              key={g}
              className={`chip ${evaluation.gold === g ? 'selected' : ''}`}
              style={{ padding: '2px 7px', fontSize: 10.5 }}
              onClick={() => onChangeGold(g)}
            >
              {g}金
            </button>
          ))}
        </div>
      )}

      {/* Benchmarks & Actionable Guidance */}
      <div style={{ marginTop: 7, fontSize: 11, color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div>
          <strong style={{ color: '#e2e8f0' }}>標準線：</strong>
          {evaluation.round}（Lv{evaluation.benchmark.expectedLevel}）偏少 ≤{evaluation.benchmark.p25}金｜中位{' '}
          <strong style={{ color: '#fde68a' }}>{evaluation.benchmark.p50}金</strong>｜偏多 ≥{evaluation.benchmark.p75}金
        </div>
        <div style={{ color: '#94a3b8' }}>• {evaluation.interestTip}</div>
        {!compact && <div style={{ color: '#94a3b8' }}>• {evaluation.levelTip}</div>}
        <div style={{ color: evaluation.statusColor, fontWeight: 600 }}>→ {evaluation.actionTip}</div>
        {!compact && (
          <div style={{ fontSize: 10, color: '#64748b', marginTop: 1 }}>
            ※ {evaluation.methodologyNote}
          </div>
        )}
      </div>
    </div>
  );
};
