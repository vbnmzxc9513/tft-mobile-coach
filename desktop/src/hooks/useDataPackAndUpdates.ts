import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type {
  AppBuildInfo,
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
  DataPackStatus,
  HudCalibration,
  LiveDetectionFrame,
  LiveStatsBundle,
  OverlayConfig,
  S19DataBundle,
  TftOverlayApi,
} from '../types';

export function useDataPackAndUpdates(
  api: TftOverlayApi,
  onInitialDetectionRef: MutableRefObject<((frame: LiveDetectionFrame | null) => void) | null>
) {
  const [s19, setS19] = useState<S19DataBundle | null>(null);
  const [liveStats, setLiveStats] = useState<LiveStatsBundle | null>(null);
  const [dataPackStatus, setDataPackStatus] = useState<DataPackStatus | null>(null);
  const [appBuildInfo, setAppBuildInfo] = useState<AppBuildInfo | null>(null);
  const [appUpdateCheck, setAppUpdateCheck] = useState<AppUpdateCheckResult | null>(null);
  const [appUpdateProgress, setAppUpdateProgress] = useState<AppUpdateDownloadProgress | null>(null);
  const [config, setConfig] = useState<OverlayConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const s19Ref = useRef<S19DataBundle | null>(s19);
  s19Ref.current = s19;
  const liveStatsRef = useRef<LiveStatsBundle | null>(liveStats);
  liveStatsRef.current = liveStats;
  const configRef = useRef<OverlayConfig | null>(config);
  configRef.current = config;

  useEffect(() => {
    Promise.all([
      api.getS19Data(),
      api.getLiveStats(),
      api.getConfig(),
      api.getLastDetection(),
      api.getDataPackStatus(),
      api.getAppBuildInfo(),
    ])
      .then(([bundle, stats, cfg, lastDet, packStatus, buildInfo]) => {
        s19Ref.current = bundle;
        liveStatsRef.current = stats;
        configRef.current = cfg;
        setS19(bundle);
        setLiveStats(stats);
        setConfig(cfg);
        setDataPackStatus(packStatus);
        setAppBuildInfo(buildInfo);
        onInitialDetectionRef.current?.(lastDet);
      })
      .catch((err) => {
        setLoadError(err instanceof Error ? err.message : '無法載入資料包');
      });
  }, [api, onInitialDetectionRef]);

  useEffect(() => {
    const unsubStats = api.onLiveStatsUpdated((stats) => setLiveStats(stats));
    const unsubCfg = api.onConfigChanged((cfg) => setConfig(cfg));
    const unsubPack = api.onDataPackUpdated((ev) => {
      setS19(ev.s19);
      setLiveStats(ev.liveStats);
      setDataPackStatus(ev.packStatus);
    });
    const unsubAppCheck = api.onAppUpdateChecked((res) => setAppUpdateCheck(res));
    const unsubAppProg = api.onAppUpdateProgress((prog) => setAppUpdateProgress(prog));
    return () => {
      unsubStats();
      unsubCfg();
      unsubPack();
      unsubAppCheck();
      unsubAppProg();
    };
  }, [api]);

  const refreshLiveStats = useCallback(async () => {
    const fresh = await api.refreshLiveStats();
    setLiveStats(fresh);
  }, [api]);

  const saveConfig = useCallback(
    async (partial: Partial<OverlayConfig>) => {
      const updated = await api.saveConfig(partial);
      setConfig(updated);
    },
    [api]
  );

  const setAutoScan = useCallback(
    async (enabled: boolean) => {
      const updated = await api.setAutoScan(enabled);
      setConfig(updated);
    },
    [api]
  );

  const setShowHud = useCallback(
    async (visible: boolean) => {
      const updated = await api.setShowHud(visible);
      setConfig(updated);
    },
    [api]
  );

  const updateCalibration = useCallback(
    async (cal: Partial<HudCalibration>) => {
      const updated = await api.updateCalibration(cal);
      setConfig(updated);
    },
    [api]
  );

  const checkDataPackUpdate = useCallback(
    async (force = false) => {
      const res = await api.checkDataPackUpdate(force);
      setDataPackStatus(res.pack);
      if (res.status === 'updated') {
        const [freshS19, freshStats] = await Promise.all([api.getS19Data(), api.getLiveStats()]);
        setS19(freshS19);
        setLiveStats(freshStats);
      }
      return res;
    },
    [api]
  );

  const checkAppUpdate = useCallback(async () => {
    const res = await api.checkAppUpdate();
    setAppUpdateCheck(res);
    return res;
  }, [api]);

  const downloadAndApplyAppUpdate = useCallback(async () => {
    setAppUpdateProgress({ percent: 0, downloadedMB: 0, totalMB: 0 });
    try {
      return await api.downloadAndApplyAppUpdate();
    } finally {
      setAppUpdateProgress(null);
    }
  }, [api]);

  const openReleasePage = useCallback(() => api.openReleasePage(), [api]);

  return {
    s19,
    liveStats,
    dataPackStatus,
    appBuildInfo,
    appUpdateCheck,
    appUpdateProgress,
    config,
    setConfig,
    loadError,
    s19Ref,
    liveStatsRef,
    configRef,
    refreshLiveStats,
    saveConfig,
    setAutoScan,
    setShowHud,
    updateCalibration,
    checkDataPackUpdate,
    checkAppUpdate,
    downloadAndApplyAppUpdate,
    openReleasePage,
  };
}
