"use client";

import { useEffect, useState } from "react";
import { cp } from "@/lib/api/controlPlane";
import { formatChatModelDisplayLabel } from "@/lib/chat/modelConfig";

interface ChatModelHealth {
  chatModelGeneral?: string;
  chatModelLabel?: string;
}

export function useChatModelDisplay(selectedModel?: string | null) {
  const [chatModelGeneral, setChatModelGeneral] = useState<string | null>(null);
  const [chatModelLabel, setChatModelLabel] = useState<string | null>(null);
  // SYS-30: the Models screen's Default is the truth; the env names from
  // /api/health are only the fallback when the catalog can't be read.
  const [catalogDefault, setCatalogDefault] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    fetch("/api/health", { credentials: "same-origin" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: ChatModelHealth | null) => {
        if (cancelled || !body) return;
        if (typeof body.chatModelGeneral === "string") {
          setChatModelGeneral(body.chatModelGeneral);
        }
        if (typeof body.chatModelLabel === "string") {
          setChatModelLabel(body.chatModelLabel);
        }
      })
      .catch(() => {
        // Keep fallback badge text when health is unreachable.
      });

    cp<{ models?: Array<{ tag: string; name: string; is_default: boolean }> }>("/api/models")
      .then((data) => {
        if (cancelled) return;
        const def = data.models?.find((m) => m.is_default);
        if (def) setCatalogDefault(def.name);
      })
      .catch(() => {
        // No query permission or API down: the env label stays.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const selectedLabel = selectedModel
    ? formatChatModelDisplayLabel(selectedModel)
    : catalogDefault ?? chatModelLabel ?? formatChatModelDisplayLabel(chatModelGeneral ?? "");
  const badgeText = `General · ${selectedLabel}`;

  return {
    chatModelGeneral,
    chatModelLabel,
    badgeText,
    stageLabel: selectedLabel
  };
}
