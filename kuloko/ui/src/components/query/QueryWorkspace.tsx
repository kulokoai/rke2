"use client";

import { useEffect, useMemo, useState } from "react";
import { submitQuery } from "@/lib/api/queryClient";
import { ChatModel, QueryResponse } from "@/lib/types/query";
import { AnswerPanel } from "@/components/query/AnswerPanel";
import { SourcesPanel } from "@/components/query/SourcesPanel";

import { clampTopK, DEFAULT_TOP_K, TOP_K_MAX, TOP_K_MIN } from "@/lib/query/topKConfig";
import { DEFAULT_OLLAMA_CHAT_MODEL_GENERAL } from "@/lib/chat/modelConfig";
import { useCatalogModels } from "@/lib/chat/useCatalogModels";

export function QueryWorkspace() {
  const [query, setQuery] = useState("");
  const [chatModel, setChatModel] = useState<ChatModel>(DEFAULT_OLLAMA_CHAT_MODEL_GENERAL);
  const { models: catalogModels, loaded: catalogLoaded, defaultTag } = useCatalogModels();
  // Adopt the role-filtered catalog once loaded (see KulokoChatShell).
  useEffect(() => {
    if (catalogLoaded && !catalogModels.some((m) => m.tag === chatModel)) {
      setChatModel(defaultTag);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogLoaded, catalogModels, defaultTag]);
  const [topK, setTopK] = useState<number>(DEFAULT_TOP_K);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<QueryResponse | null>(null);

  const isSubmitDisabled = useMemo(() => loading || query.trim().length === 0, [loading, query]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const response = await submitQuery({
        query,
        top_k: topK > 0 ? topK : undefined,
        ...(chatModel ? { chat_model: chatModel } : {}),
        vector_store: "general"
      });
      setResult(response);
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : "Unknown error";
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="container grid">
      <div className="card">
        <h1>RAGTiny Query Workspace</h1>
        <p>Query your indexed documents and view structured outputs.</p>
      </div>

      <form className="card grid" onSubmit={onSubmit}>
        <div>
          <label className="label" htmlFor="query">
            Query
          </label>
          <textarea
            id="query"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Ask about invoices, operations, or indexed document content..."
          />
        </div>

        <div className="grid grid-2">
          <div>
            <span className="label">Knowledge base</span>
            <p className="mutedText smallText">General documents (<code>rag-docs</code>)</p>
            <label className="label" htmlFor="chat-model">
              LLM
            </label>
            <select
              id="chat-model"
              value={chatModel}
              onChange={(event) => setChatModel(event.target.value as ChatModel)}
              disabled={loading || catalogModels.length === 0}
            >
              {catalogModels.map((option) => (
                <option key={option.tag} value={option.tag}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label" htmlFor="top-k">
              top_k
            </label>
            <input
              id="top-k"
              type="number"
              min={TOP_K_MIN}
              max={TOP_K_MAX}
              value={topK}
              onChange={(event) =>
                setTopK(clampTopK(Number.parseInt(event.target.value || String(DEFAULT_TOP_K), 10)))
              }
            />
          </div>
        </div>

        <div>
          <button type="submit" disabled={isSubmitDisabled}>
            {loading ? "Running..." : "Run query"}
          </button>
        </div>
      </form>

      <div className="grid grid-2">
        <AnswerPanel result={result} error={error} loading={loading} />
        <SourcesPanel sources={result?.sources} />
      </div>
    </div>
  );
}
