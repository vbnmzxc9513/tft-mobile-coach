import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { OverlayConfig, S19DataBundle, TftOverlayApi } from '../types';
import { isElectronRuntime } from '../lib/bridge';
import { applyRosterSync, type RosterState } from '../lib/shopTracker';

interface UseAutoRosterSyncParams {
  api: TftOverlayApi;
  config: OverlayConfig | null;
  configRef: MutableRefObject<OverlayConfig | null>;
  isLoading: boolean;
  s19: S19DataBundle | null;
  roster: RosterState;
  rosterRef: MutableRefObject<RosterState>;
  setRoster: Dispatch<SetStateAction<RosterState>>;
}

function rosterSignature(state: RosterState): string {
  return JSON.stringify([
    state.match,
    state.round,
    state.trackedBench,
    state.trackedBoard,
    state.inferredBoard?.lockedCertainIds,
  ]);
}

export function useAutoRosterSync({
  api,
  config,
  configRef,
  isLoading,
  s19,
  roster,
  rosterRef,
  setRoster,
}: UseAutoRosterSyncParams) {
  const budgetRef = useRef({ match: 0, last: 0, count: 0, round: '', busy: false });

  useEffect(() => {
    if (
      !isElectronRuntime() ||
      !config?.autoVlmRosterSync ||
      isLoading ||
      !s19 ||
      !roster.frame ||
      roster.frame.augmentModalActive
    ) {
      return;
    }
    const key = config.provider === 'openai' ? config.openaiApiKey : config.geminiApiKey;
    if (!key.trim()) return;
    const gate = budgetRef.current;
    if (gate.match !== roster.match) Object.assign(gate, { match: roster.match, count: 0, round: '' });
    const now = Date.now();
    const round = roster.frame.telemetry?.round;
    const stageStart = round != null && /^(2|3|4|5)-1$/.test(round) && gate.round !== round;
    const unknownReady = roster.benchBarVisible && roster.unknownSince != null && now - roster.unknownSince > 4_000;
    if (gate.busy || gate.count >= 3 || now - gate.last <= 45_000 || (!stageStart && !unknownReady)) return;

    const expected = rosterSignature(roster);
    Object.assign(gate, { last: now, count: gate.count + 1, round: round ?? gate.round, busy: true });
    void api
      .askCoach({ mode: 'roster_sync', messages: [] })
      .then((result) => {
        const latest = rosterRef.current;
        if (!configRef.current?.autoVlmRosterSync || rosterSignature(latest) !== expected) return;
        const updated = applyRosterSync(latest, result, s19);
        rosterRef.current = updated;
        setRoster(updated);
      })
      .catch(() => {
        // Keep the locally tracked roster when the optional provider cannot reconcile.
      })
      .finally(() => {
        gate.busy = false;
      });
  }, [api, config, configRef, isLoading, roster, rosterRef, setRoster, s19]);
}
