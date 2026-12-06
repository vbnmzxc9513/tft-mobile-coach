import React, { useEffect, useMemo, useState } from 'react';
import type { LiveDetectionFrame, OverlayConfig } from './types';
import type { HudShopScores } from '../electron/visionEngine';
import { getOverlayApi } from './lib/bridge';

/**
 * Full-screen permanently click-through HUD window (`#hud`).
 * Automatically renders live Tier / Avg Place / Win% / Top4% badges directly over TFT's
 * 5 shop cards, 3 augment selection cards, and left item bench — ZERO LLM required.
 */
export const HudOverlay: React.FC = () => {
  const api = useMemo(() => getOverlayApi(), []);
  const [frame, setFrame] = useState<LiveDetectionFrame | null>(null);
  const [config, setConfig] = useState<OverlayConfig | null>(null);
  const [shopScores, setShopScores] = useState<HudShopScores | null>(null);

  useEffect(() => {
    void Promise.all([api.getLastDetection(), api.getConfig()]).then(([last, cfg]) => {
      setFrame(last);
      setConfig(cfg);
    });
    const unsubDet = api.onLiveDetection((next) => setFrame(next));
    const unsubCfg = api.onConfigChanged((next) => setConfig(next));
    const unsubScores = api.onHudShopScores?.(setShopScores);
    return () => {
      unsubDet();
      unsubCfg();
      unsubScores?.();
    };
  }, [api]);

  if (!config || !config.showOnScreenHud) return null;

  const showBoxes = config.calibration.showBoxes;
  const viewport = frame?.hudViewport;
  const status = !config.autoScanEnabled ? '浮標已開啟 · 自動掃描暫停'
    : !frame ? '浮標已開啟 · 正在擷取'
      : !frame.tftWindowFound ? '浮標已開啟 · 等待 TFT 對局'
        : viewport === null ? '已擷取 TFT · 等待畫面對齊'
          : !frame.shop.some((slot) => slot.championId && slot.tier) && !frame.augmentModalActive && !frame.items.length
            ? '浮標已開啟 · 等待商店或增幅辨識' : null;
  if (status) return <div className="fullscreen-hud-root"><span className="hud-capture-status">{status}</span></div>;

  return (
    <div className="fullscreen-hud-root">
      <div style={viewport ? {
        position: 'absolute', left: `${viewport.x * 100}%`, top: `${viewport.y * 100}%`,
        width: `${viewport.w * 100}%`, height: `${viewport.h * 100}%`,
      } : { position: 'absolute', inset: 0 }}>
      {/* Shop Card Floating Badges */}
      {frame?.shop.map((slot) => {
        const leftPct = slot.box.x * 100;
        const topPct = slot.box.y * 100;
        const widthPct = slot.box.w * 100;
        const heightPct = slot.box.h * 100;
        const score = shopScores?.timestamp === frame.timestamp
          ? shopScores.slots.find((entry) => entry.slot === slot.slot && entry.championId === slot.championId)?.score
          : undefined;

        return (
          <React.Fragment key={`shop-${slot.slot}`}>
            {showBoxes && (
              <div
                className="hud-calib-box"
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                }}
              >
                <span>商店 {slot.slot + 1}</span>
              </div>
            )}

            {slot.championId && slot.tier && (
              <div
                className={`hud-shop-badge ${slot.inPinnedComp ? 'pinned' : slot.inTransitionPick ? 'transition' : ''}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${Math.max(1, topPct - 4.4)}%`,
                  width: `${widthPct}%`,
                }}
              >
                <div className="hud-shop-badge-top">
                  <span className={`tier-pill tier-${slot.tier}`}>{slot.tier}</span>
                  <span className="hud-shop-name">{slot.name}</span>
                  {score != null && <strong className="hud-shop-score">{score > 0 ? '+' : ''}{score} 分</strong>}
                  {slot.inPinnedComp ? (
                    <span className="hud-pin-star">★ 必買</span>
                  ) : slot.inTransitionPick ? (
                    <span className="hud-trans-tag">⚡ 過渡</span>
                  ) : null}
                </div>
                <div className="hud-shop-metrics">
                  <span>均 #{slot.avgPlace?.toFixed(2)}</span>
                  <span>前四 {slot.top4Rate}%</span>
                  <span>勝 {slot.winRate}%</span>
                </div>
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* Augment Selection Floating Badges */}
      {frame?.augmentModalActive &&
        frame.augments.map((aug) => {
          const leftPct = aug.box.x * 100;
          const topPct = aug.box.y * 100;
          const widthPct = aug.box.w * 100;
          const heightPct = aug.box.h * 100;

          return (
            <React.Fragment key={`aug-${aug.slot}`}>
              {showBoxes && (
                <div
                  className="hud-calib-box aug"
                  style={{
                    left: `${leftPct}%`,
                    top: `${topPct}%`,
                    width: `${widthPct}%`,
                    height: `${heightPct}%`,
                  }}
                >
                  <span>增幅 {aug.slot + 1}</span>
                </div>
              )}

              {aug.augmentId && (
                <div
                  className="hud-aug-badge"
                  style={{
                    left: `${Math.max(1, leftPct - 5.5)}%`,
                    top: `${Math.max(1, topPct - 8.5)}%`,
                    width: `${widthPct + 11}%`,
                  }}
                >
                  <div className="hud-shop-badge-top">
                    {aug.editorialTier && <span className={`tier-pill tier-${aug.editorialTier}`}>{aug.editorialTier}</span>}
                    {aug.rarityLabel && <span className="hud-rarity-tag">{aug.rarityLabel}</span>}
                    <span className="hud-shop-name">{aug.name}</span>
                  </div>
                  {aug.desc && <div className="hud-aug-desc">{aug.desc}</div>}
                </div>
              )}
            </React.Fragment>
          );
        })}

      {/* Detected Item Bench Floating Strip (hidden while Augment modal is open to avoid overlap) */}
      {frame && !frame.augmentModalActive && frame.items.length > 0 && (
        <div className="hud-items-strip">
          <div className="hud-items-title">自動偵測裝備</div>
          {frame.items.slice(0, 6).map((item) => (
            <div key={`${item.slot}-${item.itemId}`} className="hud-item-row">
              {item.tier && <span className={`tier-pill tier-${item.tier}`}>{item.tier}</span>}
              <span className="hud-item-name">{item.name}</span>
              {item.avgPlace !== null && (
                <span className="hud-item-stat">
                  #{item.avgPlace.toFixed(2)} · 勝{item.winRate}%
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Calibration helper when no augment modal is active */}
      {showBoxes && viewport === undefined && !frame?.augmentModalActive && (
        <>
          {[0.241, 0.472, 0.703].map((x, idx) => (
            <div
              key={`aug-cal-${idx}`}
              className="hud-calib-box aug"
              style={{
                left: `${x * 100}%`,
                top: `${(0.278 + config.calibration.augmentYOffset) * 100}%`,
                width: '5.6%',
                height: '9.8%',
              }}
            >
              <span>增幅 {idx + 1}</span>
            </div>
          ))}
        </>
      )}
      </div>
    </div>
  );
};
