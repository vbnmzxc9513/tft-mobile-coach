import { OverlayConfig } from './configStore';
import type { LiveStatsBundle } from './liveStatsService';
import { S19Bundle } from './s19Data';
import { getPatchNotes } from './patchNotes';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  imageDataUrl?: string;
}

export interface AskCoachPayload {
  messages: ChatTurn[];
  stageContext?: string;
  selectedComponents?: string[];
  detectedSummary?: string;
  pinnedCompSummary?: string;
  ragContext?: string;
  mode?: 'chat' | 'comp_direction' | 'roster_sync';
}

export interface TranscribeAudioPayload {
  audioBase64: string;
  mimeType: string;
}

function buildSystemPrompt(s19: S19Bundle, liveStats: LiveStatsBundle): string {
  const unlockSummary = s19.catalog.champions
    .filter((c) => c.unlockable && c.unlock)
    .map((c) => {
      const lv = c.unlock!.required_level > 0 ? `Lv${c.unlock!.required_level}+ ` : '';
      const conds = c.unlock!.conditions.map((cond) => cond.description).join('；');
      return `- ${c.name}（${c.cost}費）：${lv}${conds}`;
    })
    .join('\n');

  const topLiveComps = liveStats.liveComps
    .slice(0, 10)
    .map(
      (c) =>
        `- [${c.tier}] ${c.name}（${c.levelling}）：均名 #${c.avgPlace}｜前四 ${c.top4Rate}%｜吃雞 ${c.winRate}%｜核心：${c.unitNames.slice(0, 6).join('、')}`
    )
    .join('\n');

  const { rulesPatch, reworks, levelEight } = getPatchNotes(s19.rules, s19.current.patch);
  const itemReworks = Object.entries(reworks)
    .map(([id, desc]) => `- ${id.replace(/^DA_/, '')}: ${desc}`)
    .join('\n');
  const mechanics = s19.rules.set_mechanics as { unlockables?: { rules_zh_tw?: string[] } } | undefined;
  const unlockRules = (mechanics?.unlockables?.rules_zh_tw ?? []).map((line) => `- ${line}`).join('\n');

  return `你是《聯盟戰棋》（TFT）台服繁體中文（TW2）按需問答教練，目前版本為 **Set ${liveStats.set}「${s19.current.title_zh_tw}」Patch ${liveStats.patch}**。
平常的英雄／裝備 Tier、雙視角評分（過渡分 vs 終陣分）與進牌數據已由本機零 LLM 引擎直接算出；使用者現在主動向你發問，請優先引用 [本機評分引擎 RAG 檢索依據] 中的實際分數與數據，給出精簡、實戰可執行的繁中建議。

## 當前版本核心規則
- ${levelEight}。
${unlockRules}

${itemReworks ? `## ${rulesPatch} 重要道具重製\n${itemReworks}` : ''}

## 當前排位 Top 10 即時陣容（已分析 ${liveStats.totalBoardsAnalyzed.toLocaleString()} 場）
${topLiveComps}

## S${s19.current.set} 解鎖英雄條件
${unlockSummary}

## 回覆格式（適合透明側欄快速掃讀）
- **🎯 核心結論**：直接回答問題或當回合最優先動作（引用雙視角評分／進牌分）
- **🧭 彈性過渡 → 終陣路線**：給出 2 條可行路線、啟動點與強度對比
- **👀 下步進牌／合裝觀察**：進什麼牌或合什麼泛用裝就鎖定／轉陣
若附截圖，看不清的欄位明確寫「看不清」，絕不瞎猜。`;
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function buildAugmentedUserText(text: string, payload: AskCoachPayload): string {
  const extras: string[] = [];
  if (payload.stageContext) extras.push(`階段：${payload.stageContext}`);
  if (payload.selectedComponents?.length) extras.push(`手上散件：${payload.selectedComponents.join('、')}`);
  if (payload.pinnedCompSummary) extras.push(`釘選目標陣容：${payload.pinnedCompSummary}`);
  if (payload.detectedSummary) extras.push(`本機自動偵測盤面：${payload.detectedSummary}`);
  const sections: string[] = [];
  if (extras.length > 0) sections.push(`[當前狀態]\n${extras.join('\n')}`);
  if (payload.ragContext?.trim()) {
    sections.push(`[本機評分引擎 RAG 檢索依據]\n${payload.ragContext.trim()}`);
  }
  if (sections.length === 0) return text;
  return `${sections.join('\n\n')}\n\n[提問]\n${text}`;
}

async function callGemini(
  config: OverlayConfig,
  systemPrompt: string,
  payload: AskCoachPayload
): Promise<string> {
  if (!config.geminiApiKey.trim()) {
    throw new Error('尚未設定 Gemini API Key（非 LLM 的自動偵測與數據榜單皆可免費離線運作；若要使用 AI 問答請到「設定」填入 Key）。');
  }

  const contents = payload.messages.map((turn, idx) => {
    const parts: Array<Record<string, unknown>> = [];
    const text =
      idx === payload.messages.length - 1 && turn.role === 'user'
        ? buildAugmentedUserText(turn.text, payload)
        : turn.text;
    if (text.trim()) parts.push({ text });
    if (turn.imageDataUrl) {
      const parsed = parseDataUrl(turn.imageDataUrl);
      if (parsed) {
        parts.push({ inline_data: { mime_type: parsed.mimeType, data: parsed.base64 } });
      }
    }
    return { role: turn.role === 'assistant' ? 'model' : 'user', parts };
  });

  const model = config.geminiModel.trim() || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey.trim())}`;

  const response = await fetch(url, {
    method: 'POST',
    signal: payload.mode === 'roster_sync' ? AbortSignal.timeout(20_000) : undefined,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: { temperature: 0.4, maxOutputTokens: 1024 },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini API 錯誤 (${response.status}): ${errText.slice(0, 260)}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const reply = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
  if (!reply) throw new Error('Gemini 回傳空內容，請重試。');
  return reply;
}

async function callOpenAiCompatible(
  config: OverlayConfig,
  systemPrompt: string,
  payload: AskCoachPayload
): Promise<string> {
  if (!config.openaiApiKey.trim()) {
    throw new Error('尚未設定 OpenAI 相容 API Key（非 LLM 的自動偵測與數據榜單不需 Key；若要使用 AI 問答請到「設定」填入）。');
  }

  const baseUrl = (config.openaiBaseUrl.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = config.openaiModel.trim() || 'gpt-4o-mini';

  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }];
  payload.messages.forEach((turn, idx) => {
    const text =
      idx === payload.messages.length - 1 && turn.role === 'user'
        ? buildAugmentedUserText(turn.text, payload)
        : turn.text;

    if (turn.imageDataUrl) {
      messages.push({
        role: turn.role,
        content: [
          { type: 'text', text: text || '請分析這張 TFT S19 畫面。' },
          { type: 'image_url', image_url: { url: turn.imageDataUrl, detail: 'high' } },
        ],
      });
    } else {
      messages.push({ role: turn.role, content: text });
    }
  });

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal: payload.mode === 'roster_sync' ? AbortSignal.timeout(20_000) : undefined,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.openaiApiKey.trim()}`,
    },
    body: JSON.stringify({ model, messages, temperature: 0.4, max_tokens: 1024 }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenAI 相容 API 錯誤 (${response.status}): ${errText.slice(0, 260)}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const reply = data.choices?.[0]?.message?.content?.trim();
  if (!reply) throw new Error('模型回傳空內容，請檢查設定。');
  return reply;
}

export async function askCoach(
  config: OverlayConfig,
  s19: S19Bundle,
  liveStats: LiveStatsBundle,
  payload: AskCoachPayload
): Promise<string> {
  const systemPrompt = payload.mode === 'roster_sync'
    ? '只辨識玩家自己的盤面與備戰區，備戰區由左到右。省略看不清的棋子。只回傳 JSON ' +
      '{"board":[{"id":"合法ID","stars":1}],"bench":[{"id":"合法ID","stars":1}]}。合法名稱與 ID：' +
      s19.catalog.champions.map((unit) => `${unit.name}=${unit.id}`).join('、')
    : buildSystemPrompt(s19, liveStats);
  if (config.provider === 'openai') {
    return callOpenAiCompatible(config, systemPrompt, payload);
  }
  return callGemini(config, systemPrompt, payload);
}

export async function transcribeAudioWithGemini(
  config: OverlayConfig,
  payload: TranscribeAudioPayload
): Promise<string> {
  if (!config.geminiApiKey.trim()) {
    throw new Error('語音轉錄備援需要 Gemini API Key（或使用系統內建語音辨識）。');
  }
  const model = config.geminiModel.trim() || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey.trim())}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: '請將這段台灣繁體中文語音精確轉成純文字（聯盟戰棋 TFT S19 提問，只輸出轉錄文字，不要加額外說明）。',
            },
            { inline_data: { mime_type: payload.mimeType, data: payload.audioBase64 } },
          ],
        },
      ],
      generationConfig: { temperature: 0.1, maxOutputTokens: 256 },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`語音轉錄失敗 (${response.status}): ${errText.slice(0, 200)}`);
  }
  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim() || '';
}

export async function testAiConnection(
  config: OverlayConfig,
  s19: S19Bundle,
  liveStats: LiveStatsBundle
): Promise<string> {
  return askCoach(config, s19, liveStats, {
    messages: [{ role: 'user', text: '請用一句繁體中文回覆「S19 稜鏡巡演 AI 問答連線成功」，不要多說其他字。' }],
  });
}
