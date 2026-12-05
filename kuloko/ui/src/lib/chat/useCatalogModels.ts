"use client";

/**
 * WP1a-4b — the model picker's data source: GET /api/models (kuloko-api).
 *
 * The list is already role-filtered server-side (enabled models, group
 * visibility) and the gateway re-validates chat_model on every query — this
 * hook only mirrors the server's claim, it never widens it. On fetch
 * failure the list stays empty: callers hide the picker and omit
 * chat_model, so the flow's default model applies.
 */

import { useEffect, useState } from "react";
import { cp } from "@/lib/api/controlPlane";

export type CatalogModel = {
  tag: string;
  name: string;
  purpose: string | null;
  is_default: boolean;
  num_ctx?: number;
  ctx_char_budget?: number | null;
};

export function useCatalogModels() {
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    cp<{ models: CatalogModel[] }>("/api/models")
      .then((data) => {
        if (!alive) return;
        setModels(Array.isArray(data.models) ? data.models : []);
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const defaultTag =
    models.find((m) => m.is_default)?.tag ?? models[0]?.tag ?? "";

  return { models, loaded, defaultTag };
}
