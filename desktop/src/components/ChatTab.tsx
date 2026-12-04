import React, { useEffect, useRef, useState } from 'react';
import { Camera, Compass, Mic, MicOff, Send, Sparkles, Trash2, X } from 'lucide-react';
import type { ChatMessage, OverlayConfig } from '../types';
import type { RagRetrievalResult } from '../lib/ragRetriever';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { RagEvidenceDrawer } from './RagEvidenceDrawer';

interface ChatTabProps {
  messages: ChatMessage[];
  pendingImage: { dataUrl: string; label: string } | null;
  isLoading: boolean;
  config: OverlayConfig;
  selectedStage: string;
  selectedComponentNames: string[];
  ragResult: RagRetrievalResult | null;
  onSetPendingImage: (img: { dataUrl: string; label: string } | null) => void;
  onCaptureScreen: (mode: 'chat' | 'comp_direction') => Promise<void>;
  onSendMessage: (text: string, mode?: 'chat' | 'comp_direction') => Promise<void>;
  onClearChat: () => void;
  onOpenSettings: () => void;
}

function renderFormattedText(text: string): React.ReactNode {
  // Lightweight safe formatter for **bold** and line breaks inside the HUD.
  const lines = text.split('\n');
  return lines.map((line, lineIdx) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return (
      <div key={lineIdx} style={{ minHeight: line.trim() ? undefined : 6 }}>
        {parts.map((part, idx) =>
          part.startsWith('**') && part.endsWith('**') ? (
            <strong key={idx} style={{ color: '#fde68a' }}>
              {part.slice(2, -2)}
            </strong>
          ) : (
            <React.Fragment key={idx}>{part}</React.Fragment>
          )
        )}
      </div>
    );
  });
}

export const ChatTab: React.FC<ChatTabProps> = ({
  messages,
  pendingImage,
  isLoading,
  config,
  selectedStage,
  selectedComponentNames,
  ragResult,
  onSetPendingImage,
  onCaptureScreen,
  onSendMessage,
  onClearChat,
  onOpenSettings,
}) => {
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  const hasApiKey =
    config.provider === 'gemini' ? Boolean(config.geminiApiKey.trim()) : Boolean(config.openaiApiKey.trim());

  const { isListening, isTranscribing, interimText, voiceError, toggleListening } = useVoiceInput((spoken) => {
    setInput((prev) => (prev ? `${prev} ${spoken}` : spoken));
  });

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  const handleSubmit = async () => {
    const trimmed = input.trim();
    if ((!trimmed && !pendingImage) || isLoading) return;
    setInput('');
    await onSendMessage(trimmed || '請分析這張 TFT S19 畫面，給我這回合動作與定陣建議。', 'chat');
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type.startsWith('image/')) {
        const blob = items[i].getAsFile();
        if (!blob) continue;
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            onSetPendingImage({ dataUrl: reader.result, label: '剪貼簿圖片' });
          }
        };
        reader.readAsDataURL(blob);
        e.preventDefault();
        break;
      }
    }
  };

  return (
    <div className="tab-body">
      <div className="scroll-pane">
        {!hasApiKey && (
          <div className="card card-gold" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div style={{ fontSize: 11.5 }}>
              尚未填入 <strong style={{ color: '#fde68a' }}>{config.provider === 'gemini' ? 'Gemini' : 'OpenAI'}</strong> API Key，填入後即可即時讀圖與互動對話。
            </div>
            <button className="btn-secondary" onClick={onOpenSettings} style={{ whiteSpace: 'nowrap' }}>
              去設定
            </button>
          </div>
        )}

        {ragResult && (
          <RagEvidenceDrawer
            rag={ragResult}
            label="檢視本次 RAG 檢索依據（自動帶入 AI 問答）"
          />
        )}

        <div className="chip-row">
          <button
            className="chip cyan"
            onClick={() => void onCaptureScreen('chat')}
            disabled={isLoading}
            title="快捷鍵 Alt+S"
          >
            <Camera size={12} /> 截圖問教練 (Alt+S)
          </button>
          <button
            className="chip violet"
            onClick={() => void onCaptureScreen('comp_direction')}
            disabled={isLoading}
            title="快捷鍵 Alt+D"
          >
            <Compass size={12} /> 截圖定陣 (Alt+D)
          </button>
          <button
            className="chip"
            onClick={() => void onSendMessage('我現在這套散件和階段，推薦哪 2 套 S19 19.1 定陣方向？請說明要解鎖哪些英雄。', 'comp_direction')}
            disabled={isLoading}
          >
            <Sparkles size={12} /> 依散件定陣
          </button>
          {messages.length > 0 && (
            <button className="chip" onClick={onClearChat} title="清空對話">
              <Trash2 size={11} /> 清空
            </button>
          )}
        </div>

        {(selectedComponentNames.length > 0 || selectedStage) && (
          <div style={{ fontSize: 11, color: '#94a3b8' }}>
            已帶入狀態：<span style={{ color: '#fde68a' }}>{selectedStage}</span>
            {selectedComponentNames.length > 0 && (
              <>
                {' · '}散件：<span style={{ color: '#22d3ee' }}>{selectedComponentNames.join('、')}</span>
              </>
            )}
          </div>
        )}

        {messages.length === 0 ? (
          <div className="card" style={{ color: '#cbd5e1', fontSize: 12 }}>
            <div style={{ fontWeight: 700, color: '#f5c451', marginBottom: 6 }}>
              S19 稜鏡巡演（19.1）即時教練已就緒
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: '#94a3b8' }}>
              <div>• 按 <span className="hotkey-kbd">Alt+S</span> 直接擷取 TFT 視窗並分析當回合動作</div>
              <div>• 按 <span className="hotkey-kbd">Alt+D</span> 直接擷取盤面並提供 2–3 套定陣建議</div>
              <div>• 按 <span className="hotkey-kbd">Alt+T</span> 切換滑鼠穿透，遊戲中不誤觸掛件</div>
              <div>• 點下方麥克風 🎙️ 可直接講中文發問，或直接 <span className="hotkey-kbd">Ctrl+V</span> 貼上截圖</div>
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`msg-bubble ${msg.role}`}>
              <div className="msg-meta">
                <span>{msg.role === 'user' ? '你' : 'S19 教練'}{msg.meta ? ` · ${msg.meta}` : ''}</span>
                <span>{msg.timestamp}</span>
              </div>
              {msg.imageDataUrl && <img src={msg.imageDataUrl} alt="TFT 截圖" className="msg-thumb" />}
              {renderFormattedText(msg.text)}
            </div>
          ))
        )}

        {isLoading && (
          <div className="msg-bubble assistant" style={{ color: '#f5c451' }}>
            正在分析盤面與 S19 19.1 資料…
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="composer">
        {pendingImage && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              background: 'rgba(30, 41, 59, 0.78)',
              padding: '5px 8px',
              borderRadius: 8,
              border: '1px solid rgba(34, 211, 238, 0.35)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <img
                src={pendingImage.dataUrl}
                alt="預覽"
                style={{ width: 46, height: 28, objectFit: 'cover', borderRadius: 4 }}
              />
              <span style={{ fontSize: 11, color: '#22d3ee', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                已附加：{pendingImage.label}
              </span>
            </div>
            <button className="icon-btn" onClick={() => onSetPendingImage(null)} title="移除截圖">
              <X size={12} />
            </button>
          </div>
        )}

        {(interimText || isTranscribing || voiceError) && (
          <div style={{ fontSize: 11, color: voiceError ? '#fb7185' : '#22d3ee' }}>
            {voiceError || (isTranscribing ? '正在將語音轉為繁體中文…' : `語音辨識中：${interimText}`)}
          </div>
        )}

        <div className="composer-row">
          <button
            className={`mic-btn ${isListening ? 'recording' : ''}`}
            onClick={toggleListening}
            title={isListening ? '停止語音輸入' : '語音輸入（講繁中直接提問）'}
            disabled={isLoading || isTranscribing}
          >
            {isListening ? <MicOff size={15} /> : <Mic size={15} />}
          </button>
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder="輸入問題、貼上截圖(Ctrl+V)或按麥克風說話…"
          />
          <button
            className="btn-primary"
            onClick={() => void handleSubmit()}
            disabled={isLoading || (!input.trim() && !pendingImage)}
            style={{ padding: '8px 11px' }}
          >
            <Send size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};
