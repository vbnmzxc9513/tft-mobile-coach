import { useCallback, useEffect, useRef, useState } from 'react';
import type { BugReportResult, BugReportUiSnapshot, TftOverlayApi } from '../types';

export const BUG_QUICK_TAGS = ['辨識錯角色', '座標偏移', '陣容建議怪', '卡頓異常'] as const;

interface UseBugReportParams {
  api: TftOverlayApi;
  isAndroid: boolean;
  buildUiSnapshot: () => BugReportUiSnapshot;
}

export function useBugReport({ api, isAndroid, buildUiSnapshot }: UseBugReportParams) {
  const [savingBug, setSavingBug] = useState(false);
  const [bugToast, setBugToast] = useState<{ result: BugReportResult; taggedCategory?: string } | null>(null);
  const [bugError, setBugError] = useState<string | null>(null);

  const savingBugRef = useRef(false);
  const bugToastTimerRef = useRef<number | null>(null);
  const buildUiSnapshotRef = useRef(buildUiSnapshot);
  buildUiSnapshotRef.current = buildUiSnapshot;

  const scheduleBugToastDismiss = useCallback((ms = 14000) => {
    if (bugToastTimerRef.current !== null) {
      window.clearTimeout(bugToastTimerRef.current);
    }
    bugToastTimerRef.current = window.setTimeout(() => {
      setBugToast(null);
      setBugError(null);
      bugToastTimerRef.current = null;
    }, ms);
  }, []);

  const dismissBugToast = useCallback(() => {
    if (bugToastTimerRef.current !== null) {
      window.clearTimeout(bugToastTimerRef.current);
      bugToastTimerRef.current = null;
    }
    setBugToast(null);
    setBugError(null);
  }, []);

  useEffect(() => {
    return () => {
      if (bugToastTimerRef.current !== null) {
        window.clearTimeout(bugToastTimerRef.current);
      }
    };
  }, []);

  const handleCreateBugReport = useCallback(async () => {
    if (savingBugRef.current) return;
    savingBugRef.current = true;
    setSavingBug(true);
    setBugError(null);
    try {
      const uiState = buildUiSnapshotRef.current();
      const result = await api.createBugReport(uiState);
      setBugToast({ result });
      scheduleBugToastDismiss(isAndroid ? 2600 : 15000);
    } catch (err) {
      setBugError(err instanceof Error ? err.message : '記錄 Bug 快照失敗');
      scheduleBugToastDismiss(8000);
    } finally {
      savingBugRef.current = false;
      setSavingBug(false);
    }
  }, [api, isAndroid, scheduleBugToastDismiss]);

  const handleTagBugReport = useCallback(
    async (category: string) => {
      if (!bugToast) return;
      try {
        await api.tagBugReport(bugToast.result.reportDir, category);
        setBugToast((prev) => (prev ? { ...prev, taggedCategory: category } : null));
        scheduleBugToastDismiss(10000);
      } catch {
        // Ignore tagging failure in preview mode
      }
    },
    [api, bugToast, scheduleBugToastDismiss]
  );

  useEffect(() => {
    return api.onHotkeyBugReport(() => {
      void handleCreateBugReport();
    });
  }, [api, handleCreateBugReport]);

  return {
    savingBug,
    bugToast,
    bugError,
    dismissBugToast,
    handleCreateBugReport,
    handleTagBugReport,
  };
}
