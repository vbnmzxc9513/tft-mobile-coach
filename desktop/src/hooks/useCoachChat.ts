import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { ChatMessage, OverlayConfig, TftOverlayApi } from '../types';
import type { RagRetrievalResult } from '../lib/ragRetriever';

const CAPTURE_PROMPTS: Record<'chat' | 'comp_direction', string> = {
  comp_direction:
    '請讀取這張 S19 盤面截圖的階段、血量、裝備散件與場上棋子，結合即時排位數據與各陣容啟動等級（5/6/7/8/9等），給我 2～3 套還來得及啟動的定陣或轉陣方案。',
  chat: '請判讀這張 TFT S19 畫面，告訴我這回合最優先動作、定陣取捨與下回合觀察點。',
};

function formatTime(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

interface UseCoachChatParams {
  api: TftOverlayApi;
  configRef: MutableRefObject<OverlayConfig | null>;
  isLoading: boolean;
  setIsLoading: (loading: boolean) => void;
  stageContextFull: string;
  selectedComponentNames: string[];
  getChatCoachContext: (query: string) => {
    stageContext: string;
    selectedComponents: string[];
    retrieved: RagRetrievalResult | null;
  };
  buildDetectedSummary: () => string | undefined;
  buildPinnedCompSummary: () => string | undefined;
  onOpenChat: () => void;
  onExpandForCapture: () => void;
}

export function useCoachChat({
  api,
  configRef,
  isLoading,
  setIsLoading,
  stageContextFull,
  selectedComponentNames,
  getChatCoachContext,
  buildDetectedSummary,
  buildPinnedCompSummary,
  onOpenChat,
  onExpandForCapture,
}: UseCoachChatParams) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const [pendingImage, setPendingImage] = useState<{ dataUrl: string; label: string } | null>(null);
  const [lastQueryRag, setLastQueryRag] = useState<RagRetrievalResult | null>(null);

  const sendToCoach = useCallback(
    async (
      text: string,
      mode: 'chat' | 'comp_direction' = 'chat',
      overrideImage?: { dataUrl: string; label: string } | null
    ) => {
      const imageToUse = overrideImage !== undefined ? overrideImage : pendingImage;
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text,
        imageDataUrl: imageToUse?.dataUrl,
        timestamp: formatTime(),
        meta: imageToUse ? `附圖：${imageToUse.label}` : undefined,
      };

      const nextHistory = [...messagesRef.current, userMsg];
      setMessages(nextHistory);
      if (overrideImage === undefined) setPendingImage(null);
      setIsLoading(true);
      onOpenChat();

      try {
        const ctx = getChatCoachContext(text);
        if (ctx.retrieved) setLastQueryRag(ctx.retrieved);

        const reply = await api.askCoach({
          messages: nextHistory.slice(-8).map((m) => ({
            role: m.role,
            text: m.text,
            imageDataUrl: m.imageDataUrl,
          })),
          stageContext: ctx.stageContext,
          selectedComponents: ctx.selectedComponents,
          detectedSummary: buildDetectedSummary(),
          pinnedCompSummary: buildPinnedCompSummary(),
          ragContext: ctx.retrieved?.promptBlock,
          mode,
        });

        setMessages((prev) => [
          ...prev,
          { id: `a-${Date.now()}`, role: 'assistant', text: reply, timestamp: formatTime() },
        ]);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: `⚠️ ${err instanceof Error ? err.message : '呼叫 AI 失敗'}`,
            timestamp: formatTime(),
          },
        ]);
      } finally {
        setIsLoading(false);
      }
    },
    [api, pendingImage, setIsLoading, onOpenChat, getChatCoachContext, buildDetectedSummary, buildPinnedCompSummary]
  );

  useEffect(() => {
    return api.onHotkeyCapture((ev) => {
      onExpandForCapture();
      const img = { dataUrl: ev.imageDataUrl, label: ev.sourceName };
      if (ev.autoSend) {
        void sendToCoach(CAPTURE_PROMPTS[ev.mode], ev.mode, img);
      } else {
        setPendingImage(img);
      }
    });
  }, [api, onExpandForCapture, sendToCoach]);

  const handleManualCapture = useCallback(
    async (mode: 'chat' | 'comp_direction') => {
      try {
        const shot = await api.captureScreen();
        const img = { dataUrl: shot.imageDataUrl, label: shot.sourceName };
        if (configRef.current?.autoSendOnHotkey) {
          await sendToCoach(CAPTURE_PROMPTS[mode], mode, img);
        } else {
          setPendingImage(img);
        }
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `cap-err-${Date.now()}`,
            role: 'assistant',
            text: `⚠️ ${err instanceof Error ? err.message : '擷取畫面失敗'}`,
            timestamp: formatTime(),
          },
        ]);
      }
    },
    [api, configRef, sendToCoach]
  );

  const handleAskAiDirection = useCallback(
    async (extraNote: string, withScreenshot: boolean) => {
      const notePart = extraNote.trim() ? `\n補充盤面與來牌：${extraNote.trim()}` : '';
      const prompt = `我目前在 ${stageContextFull}，手上散件：${
        selectedComponentNames.length ? selectedComponentNames.join('、') : '未指定'
      }。請考量各陣容的啟動等級（5/6/7/8/9等）與我目前的經濟健康度，告訴我現在最推薦的陣容或是否需要轉陣、核心主C與副角分配及現在該怎麼操作。${notePart}`;

      if (withScreenshot) {
        try {
          const shot = await api.captureScreen();
          await sendToCoach(prompt, 'comp_direction', {
            dataUrl: shot.imageDataUrl,
            label: shot.sourceName,
          });
        } catch (err) {
          onOpenChat();
          setMessages((prev) => [
            ...prev,
            {
              id: `dir-err-${Date.now()}`,
              role: 'assistant',
              text: `⚠️ ${err instanceof Error ? err.message : '擷取畫面失敗'}`,
              timestamp: formatTime(),
            },
          ]);
        }
      } else {
        await sendToCoach(prompt, 'comp_direction', null);
      }
    },
    [api, stageContextFull, selectedComponentNames, sendToCoach, onOpenChat]
  );

  const clearChat = useCallback(() => setMessages([]), []);

  return {
    messages,
    pendingImage,
    setPendingImage,
    isLoading,
    lastQueryRag,
    sendToCoach,
    handleManualCapture,
    handleAskAiDirection,
    clearChat,
  };
}
