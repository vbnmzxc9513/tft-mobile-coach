import React, { useState } from 'react';
import { Brain, ChevronDown, ChevronUp } from 'lucide-react';
import type { RagRetrievalResult } from '../lib/ragRetriever';

interface RagEvidenceDrawerProps {
  rag: RagRetrievalResult;
  defaultOpen?: boolean;
  label?: string;
}

export const RagEvidenceDrawer: React.FC<RagEvidenceDrawerProps> = ({
  rag,
  defaultOpen = false,
  label = '本機 RAG 檢索依據（點擊展開給 AI 參考）',
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div
      className="card"
      style={{
        borderColor: 'rgba(167, 139, 250, 0.48)',
        background: 'linear-gradient(180deg, rgba(167, 139, 250, 0.12), rgba(15, 23, 42, 0.88))',
      }}
    >
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%',
          background: 'none',
          border: 'none',
          color: '#ddd6fe',
          cursor: 'pointer',
          padding: 0,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 6,
          fontSize: 11.5,
          fontWeight: 700,
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <Brain size={13} color="#c4b5fd" /> {label}
        </span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>

      <div style={{ fontSize: 10.5, color: '#cbd5e1', marginTop: 4 }}>
        已索引 <strong style={{ color: '#ddd6fe' }}>{rag.totalIndexedChunks}</strong> 筆規則／英雄／評分片段 · 檢索 Top{' '}
        <strong style={{ color: '#67e8f9' }}>{rag.chunks.length}</strong> 筆（耗時 {rag.latencyMs.toFixed(1)}ms · 0 VRAM）
      </div>

      {open && (
        <div style={{ marginTop: 7, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {rag.chunks.map((c) => (
            <div
              key={c.id}
              style={{
                padding: '6px 8px',
                borderRadius: 8,
                background: 'rgba(11, 15, 27, 0.8)',
                border: '1px solid rgba(167, 139, 250, 0.25)',
                fontSize: 10.5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <strong style={{ color: '#ddd6fe' }}>
                  [{c.categoryLabel}] {c.title}
                </strong>
                <span style={{ fontSize: 9.5, color: '#94a3b8' }}>相關度 {c.relevance}</span>
              </div>
              <div style={{ marginTop: 3, color: '#cbd5e1', whiteSpace: 'pre-line', lineHeight: 1.45 }}>
                {c.content}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
