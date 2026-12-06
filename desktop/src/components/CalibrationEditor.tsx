import React, { useEffect, useRef, useState } from 'react';
import { normalizeCalibrationBox } from '../../electron/calibrationRegions';
import { getOverlayApi } from '../lib/bridge';
import type { CalibrationCapture, HudCalibration, NormalizedBox } from '../types';

const names: Record<string, string> = {
  round: '回合／階段', level: '等級', gold: '金錢', hp: '血量',
  shop: '商店卡面', augment: '增幅', item: '道具', bench: '備戰區',
  trait: '羈絆圖示', traitCount: '羈絆人數',
};

function label(id: string) {
  const [kind, index] = id.split(':');
  return index === undefined ? names[kind] : `${names[kind]} ${Number(index) + 1}`;
}

interface Props {
  calibration: HudCalibration;
  onSave: (cal: Partial<HudCalibration>) => Promise<void>;
  onClose: () => void;
}

export function CalibrationEditor({ calibration, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const selectedElement = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: string; startX: number; startY: number; box: NormalizedBox;
    resize: boolean; width: number; height: number;
  } | null>(null);
  const [capture, setCapture] = useState<CalibrationCapture | null>(null);
  const [windowRegions, setWindowRegions] = useState(calibration.regions ?? {});
  const [screenRegions, setScreenRegions] = useState(calibration.screenRegions ?? {});
  const screenMode = capture?.captureMode === 'screen';
  const regions = screenMode ? screenRegions : windowRegions;
  const setRegions = screenMode ? setScreenRegions : setWindowRegions;
  const [selected, setSelected] = useState('gold');
  const [zoom, setZoom] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const takeCapture = async (mode: 'window' | 'screen') => {
    setBusy(true);
    setError('');
    try {
      const snapshot = await getOverlayApi().captureCalibration?.(mode);
      if (!snapshot) throw new Error('需要 Windows 桌面版才能擷取校準畫面。');
      setCapture(snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '擷取失敗');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    dialog.current?.showModal();
    void takeCapture(calibration.captureMode ?? 'window');
  }, []);
  useEffect(() => {
    if (!drag.current) selectedElement.current?.scrollIntoView({ block: 'center', inline: 'center' });
  }, [capture, selected, zoom]);

  const setBox = (id: string, box: NormalizedBox) =>
    setRegions((previous) => ({ ...previous, [id]: normalizeCalibrationBox(box) }));

  const startDrag = (event: React.PointerEvent<HTMLDivElement>, id: string, box: NormalizedBox) => {
    const area = stage.current?.getBoundingClientRect();
    if (!area || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelected(id);
    drag.current = { id, box, startX: event.clientX, startY: event.clientY,
      width: area.width, height: area.height, resize: (event.target as HTMLElement).dataset.resize === 'true' };
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current) return;
    const x = (event.clientX - current.startX) / current.width;
    const y = (event.clientY - current.startY) / current.height;
    if (x === 0 && y === 0) return;
    const { box } = current;
    setBox(current.id, current.resize
      ? { ...box, w: Math.min(1 - box.x, box.w + x), h: Math.min(1 - box.y, box.h + y) }
      : { ...box, x: box.x + x, y: box.y + y });
  };
  const resetBox = () => setRegions(({ [selected]: _removed, ...remaining }) => remaining);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await onSave({ captureMode: capture?.captureMode, regions: windowRegions, screenRegions });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法儲存辨識框');
    } finally {
      setBusy(false);
    }
  };

  const selectedBox = capture && (regions[selected] ?? capture.boxes[selected]);
  const group = selected.split(':')[0];
  const keys = capture ? Object.keys(capture.boxes) : [];
  return (
    <dialog className="calibration-dialog" ref={dialog} aria-labelledby="calibration-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <header className="match-heading">
        <strong id="calibration-title">校正辨識框</strong>
        <button className="chip" onClick={onClose} disabled={busy}>關閉</button>
      </header>
      {error && <p role="alert">{error}</p>}
      <div className="chip-row">
        <button className={`chip${capture && !screenMode ? ' selected' : ''}`} disabled={busy}
          onClick={() => void takeCapture('window')}>擷取遊戲視窗</button>
        <button className={`chip${screenMode ? ' selected' : ''}`} disabled={busy}
          onClick={() => void takeCapture('screen')}>擷取主螢幕</button>
        {capture && <label>倍率 <select value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
          <option value={1}>適合視窗</option><option value={2}>2 倍</option><option value={4}>4 倍</option>
        </select></label>}
      </div>
      {capture && <>
        {screenMode && <small>目前校準主螢幕。儲存後，請將 TFT 保持在主螢幕前景，移動或縮放遊戲視窗後需重新對框。</small>}
        <label>辨識項目 <select value={selected} onChange={(event) => setSelected(event.target.value)}>
          {keys.map((id) => <option key={id} value={id}>{label(id)}{regions[id] ? '・手動' : ''}</option>)}
        </select></label>
        {group === 'shop' && <small>商店框對準卡面插圖，盡量避開卡名和底部的價格列。</small>}
        {group === 'augment' && <small>在三選一畫面校準，將三個框各自對準卡片上方的增幅圖示。</small>}
        {selected === 'hp' && <small>血量會跟隨右側自己的金框。手動框與該列對齊時可輔助辨識。</small>}
        {group === 'trait' && <small>可框住整條羈絆，程式會在該列尋找圖示。人數可另外校準。</small>}
        {group === 'bench' && <small>請把棋子上方的血條也框進來，以便判斷格位和星數。</small>}
        <small>拖框移動，拖右下角縮放。方向鍵移動 1 像素，Shift＋方向鍵調整大小。</small>
        <div className="calibration-canvas">
          <div className="calibration-stage" ref={stage} style={{ width: `${zoom * 100}%` }}>
            <img src={capture.imageDataUrl} width={capture.width} height={capture.height} alt="TFT 校準截圖" draggable={false} />
            {keys.filter((id) => id.split(':')[0] === group).map((id) => {
              const box = regions[id] ?? capture.boxes[id];
              const active = id === selected;
              return <div key={id} className={`calibration-region${active ? ' is-selected' : ''}`}
                ref={active ? selectedElement : undefined} role="button" tabIndex={0}
                aria-label={label(id)} aria-pressed={active}
                style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
                onPointerDown={(event) => startDrag(event, id, box)} onPointerMove={moveDrag}
                onLostPointerCapture={() => { drag.current = null; }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setSelected(id);
                    return;
                  }
                  const x = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                  const y = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
                  if (!x && !y) return;
                  event.preventDefault();
                  const dx = x / capture.width, dy = y / capture.height;
                  setBox(id, event.shiftKey
                    ? { ...box, w: Math.min(1 - box.x, box.w + dx), h: Math.min(1 - box.y, box.h + dy) }
                    : { ...box, x: box.x + dx, y: box.y + dy });
                }}>
                <span className="calibration-handle" data-resize="true" />
              </div>;
            })}
          </div>
        </div>
        {selectedBox && <small>
          X {Math.round(selectedBox.x * capture.width)} · Y {Math.round(selectedBox.y * capture.height)} ·
          寬 {Math.round(selectedBox.w * capture.width)} · 高 {Math.round(selectedBox.h * capture.height)}
        </small>}
        <footer className="chip-row">
          <button className="chip" onClick={resetBox} disabled={!regions[selected] || busy}>此框恢復自動</button>
          <button className="chip" onClick={() => setRegions({})} disabled={!Object.keys(regions).length || busy}>全部恢復自動</button>
          <button className="btn-primary" onClick={() => void save()} disabled={busy || !capture}>
            儲存並從{screenMode ? '主螢幕' : '遊戲視窗'}掃描
          </button>
        </footer>
      </>}
    </dialog>
  );
}
