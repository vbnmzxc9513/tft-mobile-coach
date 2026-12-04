import React, { useEffect, useState } from 'react';
import { CheckCircle2, CloudDownload, KeyRound, Radar, RefreshCw, ShieldAlert, Sliders, Wifi } from 'lucide-react';
import type { AiProvider, DataPackStatus, DataPackUpdateResult, OverlayConfig } from '../types';
import { getOverlayApi } from '../lib/bridge';

interface SettingsTabProps {
  config: OverlayConfig;
  dataPackStatus: DataPackStatus | null;
  riotPolicyNote: string;
  onSaveConfig: (next: Partial<OverlayConfig>) => Promise<void>;
  onCheckDataPackUpdate: (force?: boolean) => Promise<DataPackUpdateResult>;
}

const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];
const OPENAI_MODELS = ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'];

export const SettingsTab: React.FC<SettingsTabProps> = ({
  config,
  dataPackStatus,
  riotPolicyNote,
  onSaveConfig,
  onCheckDataPackUpdate,
}) => {
  const [draft, setDraft] = useState<OverlayConfig>(config);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [checkingPack, setCheckingPack] = useState(false);
  const [packResult, setPackResult] = useState<DataPackUpdateResult | null>(null);

  useEffect(() => {
    setDraft(config);
  }, [config]);

  const handleSave = async () => {
    await onSaveConfig(draft);
    setSaveMessage('設定已儲存（API Key 僅保存在本機）');
    setTimeout(() => setSaveMessage(null), 2400);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await onSaveConfig(draft);
      const reply = await getOverlayApi().testConnection();
      setTestResult({ ok: true, text: reply });
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : '連線測試失敗' });
    } finally {
      setTesting(false);
    }
  };

  const handleCheckPack = async (force = false) => {
    setCheckingPack(true);
    setPackResult(null);
    try {
      await onSaveConfig({
        autoUpdateDataPack: draft.autoUpdateDataPack,
        dataPackBaseUrl: draft.dataPackBaseUrl,
      });
      const res = await onCheckDataPackUpdate(force);
      setPackResult(res);
    } finally {
      setCheckingPack(false);
    }
  };

  const updateProvider = (provider: AiProvider) => {
    setDraft((prev) => ({ ...prev, provider }));
  };

  return (
    <div className="tab-body">
      <div className="scroll-pane">
        {/* Patch-Adaptive Data Pack Hot-Update Card */}
        <div className="card card-gold">
          <div className="section-label">
            <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#fde68a' }}>
              <CloudDownload size={12} /> 版本自適應與資料包熱更新（免重新安裝）
            </span>
            {dataPackStatus && (
              <span className="patch-badge">
                {dataPackStatus.source === 'hot_update' ? '遠端熱更新' : '內建快照'}
              </span>
            )}
          </div>

          {dataPackStatus && (
            <div style={{ fontSize: 11.5, color: '#e2e8f0', display: 'flex', flexDirection: 'column', gap: 3, marginBottom: 8 }}>
              <div>
                <strong>當前賽季：</strong>Set {dataPackStatus.set} {dataPackStatus.titleZhTw}（{dataPackStatus.livePatch} ·{' '}
                <span style={{ color: '#22d3ee' }}>DDragon {dataPackStatus.dataDragonBuild}</span>）
              </div>
              <div style={{ fontSize: 10.5, color: '#94a3b8' }}>
                資料包版本：<code style={{ color: '#fde68a' }}>{dataPackStatus.packVersion}</code>
              </div>
            </div>
          )}

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.autoUpdateDataPack}
              onChange={(e) => setDraft({ ...draft, autoUpdateDataPack: e.target.checked })}
            />
            <span>啟動時自動檢查最新版資料包（含英雄／增幅／視覺指紋／經濟曲線）</span>
          </label>

          <label style={{ display: 'block', fontSize: 11, color: '#94a3b8', marginTop: 7 }}>
            資料包來源 URL（GitHub Actions 每日自動同步官方版本）
            <input
              className="input-field"
              style={{ marginTop: 3, fontSize: 11 }}
              value={draft.dataPackBaseUrl}
              onChange={(e) => setDraft({ ...draft, dataPackBaseUrl: e.target.value })}
            />
          </label>

          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <button
              className="btn-primary"
              style={{ flex: 1 }}
              disabled={checkingPack}
              onClick={() => void handleCheckPack(false)}
            >
              <RefreshCw size={12} /> {checkingPack ? '檢查中…' : '檢查並熱更新資料包'}
            </button>
            <button
              className="btn-secondary"
              disabled={checkingPack}
              onClick={() => void handleCheckPack(true)}
              title="忽略版本號強制重新下載整個資料包"
            >
              強制重抓
            </button>
          </div>

          {packResult && (
            <div
              style={{
                marginTop: 6,
                fontSize: 11,
                color:
                  packResult.status === 'updated'
                    ? '#34d399'
                    : packResult.status === 'error'
                    ? '#fb7185'
                    : '#22d3ee',
                wordBreak: 'break-word',
              }}
            >
              {packResult.message}
            </div>
          )}
        </div>

        {/* Automation settings */}
        <div className="card">
          <div className="section-label">
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Radar size={12} color="#34d399" /> 本機自動偵測與浮動 HUD（免 LLM）
            </span>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.autoScanEnabled}
              onChange={(e) => setDraft({ ...draft, autoScanEnabled: e.target.checked })}
            />
            <span>開啟背景自動偵測（商店／增幅／裝備）</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.showOnScreenHud}
              onChange={(e) => setDraft({ ...draft, showOnScreenHud: e.target.checked })}
            />
            <span>直接在遊戲畫面上方顯示浮動 Tier／勝率標籤（永久點擊穿透）</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.lowSpecMode}
              onChange={(e) => setDraft({ ...draft, lowSpecMode: e.target.checked })}
            />
            <span>低配備省顯卡模式（推薦 GTX 950 等 2GB 顯卡：零 VRAM 軟體渲染＋降採樣掃描，切換後重開生效）</span>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8, fontSize: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>自動掃描頻率</span>
              <span style={{ color: '#22d3ee', fontWeight: 700 }}>{(draft.scanIntervalMs / 1000).toFixed(1)} 秒 / 次</span>
            </div>
            <input
              type="range"
              min={600}
              max={3000}
              step={200}
              value={draft.scanIntervalMs}
              onChange={(e) => setDraft({ ...draft, scanIntervalMs: Number(e.target.value) })}
            />
          </label>
        </div>

        {/* Optional LLM settings */}
        <div className="card">
          <div className="section-label">
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <KeyRound size={12} /> 按需 AI 問答設定（選填，不影響自動偵測與數據榜單）
            </span>
          </div>

          <div className="chip-row" style={{ marginBottom: 10 }}>
            <button
              className={`chip ${draft.provider === 'gemini' ? 'selected' : ''}`}
              onClick={() => updateProvider('gemini')}
            >
              Gemini API（推薦讀圖＋語音）
            </button>
            <button
              className={`chip ${draft.provider === 'openai' ? 'selected' : ''}`}
              onClick={() => updateProvider('openai')}
            >
              OpenAI 相容 API
            </button>
          </div>

          {draft.provider === 'gemini' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                Gemini API Key
                <input
                  type="password"
                  className="input-field"
                  style={{ marginTop: 4 }}
                  value={draft.geminiApiKey}
                  onChange={(e) => setDraft({ ...draft, geminiApiKey: e.target.value })}
                  placeholder="AIza...（不填仍可使用全部自動偵測與數據榜）"
                />
              </label>

              <label style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                模型名稱
                <input
                  className="input-field"
                  style={{ marginTop: 4 }}
                  value={draft.geminiModel}
                  onChange={(e) => setDraft({ ...draft, geminiModel: e.target.value })}
                />
              </label>
              <div className="chip-row">
                {GEMINI_MODELS.map((m) => (
                  <button
                    key={m}
                    className={`chip ${draft.geminiModel === m ? 'selected' : ''}`}
                    onClick={() => setDraft({ ...draft, geminiModel: m })}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                API Key
                <input
                  type="password"
                  className="input-field"
                  style={{ marginTop: 4 }}
                  value={draft.openaiApiKey}
                  onChange={(e) => setDraft({ ...draft, openaiApiKey: e.target.value })}
                  placeholder="sk-..."
                />
              </label>
              <label style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                Base URL（可換成 OpenRouter / 本機 Ollama 等相容端點）
                <input
                  className="input-field"
                  style={{ marginTop: 4 }}
                  value={draft.openaiBaseUrl}
                  onChange={(e) => setDraft({ ...draft, openaiBaseUrl: e.target.value })}
                />
              </label>
              <label style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                模型名稱
                <input
                  className="input-field"
                  style={{ marginTop: 4 }}
                  value={draft.openaiModel}
                  onChange={(e) => setDraft({ ...draft, openaiModel: e.target.value })}
                />
              </label>
              <div className="chip-row">
                {OPENAI_MODELS.map((m) => (
                  <button
                    key={m}
                    className={`chip ${draft.openaiModel === m ? 'selected' : ''}`}
                    onClick={() => setDraft({ ...draft, openaiModel: m })}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
            <button className="btn-primary" style={{ flex: 1 }} onClick={() => void handleSave()}>
              <CheckCircle2 size={13} /> 儲存設定
            </button>
            <button className="btn-secondary" onClick={() => void handleTest()} disabled={testing}>
              <Wifi size={13} /> {testing ? '測試中…' : '測試 AI 連線'}
            </button>
          </div>

          {saveMessage && <div style={{ marginTop: 6, fontSize: 11.5, color: '#34d399' }}>{saveMessage}</div>}
          {testResult && (
            <div
              style={{
                marginTop: 6,
                fontSize: 11.5,
                color: testResult.ok ? '#34d399' : '#fb7185',
                wordBreak: 'break-word',
              }}
            >
              {testResult.text}
            </div>
          )}
        </div>

        <div className="card">
          <div className="section-label">
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Sliders size={12} /> 視窗與透明設定
            </span>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>側欄透明度</span>
              <span style={{ color: '#fde68a', fontWeight: 700 }}>{Math.round(draft.opacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.35}
              max={0.98}
              step={0.02}
              value={draft.opacity}
              onChange={(e) => {
                const val = Number(e.target.value);
                setDraft({ ...draft, opacity: val });
                void getOverlayApi().setOpacity(val);
              }}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.autoSendOnHotkey}
              onChange={(e) => setDraft({ ...draft, autoSendOnHotkey: e.target.checked })}
            />
            <span>按 Alt+S / Alt+D 截圖後自動送給 AI 回答</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={draft.alwaysOnTop}
              onChange={(e) => setDraft({ ...draft, alwaysOnTop: e.target.checked })}
            />
            <span>視窗永遠置頂（遊戲請設「無邊框視窗」）</span>
          </label>
        </div>

        <div className="card">
          <div className="section-label">全域快捷鍵速查</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>開啟／暫停本機自動偵測</span>
              <span className="hotkey-kbd">Alt + A</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>切換側欄點擊穿透／互動</span>
              <span className="hotkey-kbd">Alt + T</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>顯示／隱藏側欄掛件</span>
              <span className="hotkey-kbd">Alt + H</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>按需截圖問 AI 教練</span>
              <span className="hotkey-kbd">Alt + S</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>按需截圖請 AI 深度定陣</span>
              <span className="hotkey-kbd">Alt + D</span>
            </div>
          </div>
        </div>

        <div className="card" style={{ borderColor: 'rgba(245, 196, 81, 0.25)', fontSize: 11, color: '#94a3b8' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, color: '#fde68a', fontWeight: 700, marginBottom: 4 }}>
            <ShieldAlert size={12} /> 合規與安全架構
          </div>
          <div>{riotPolicyNote}</div>
          <div style={{ marginTop: 4 }}>
            ※ 本掛件採純螢幕影像比對，不讀取或注入遊戲記憶體（與 Vanguard 相容）。
          </div>
        </div>
      </div>
    </div>
  );
};
