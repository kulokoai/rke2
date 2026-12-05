"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { useSession } from "@/components/providers/AuthSessionProvider";
import {
  getUserPreferenceClient,
  patchUserPreferenceClient
} from "@/lib/api/userPreferenceClient";
import { isThemeColorPreference } from "@/lib/theme/theme-colors";
import { ThemeColorPreference } from "@/lib/types/user-data";

type ThemeColorContextValue = {
  themeColor: ThemeColorPreference;
  setThemeColor: (nextColor: ThemeColorPreference) => Promise<void>;
  loading: boolean;
};

const ThemeColorContext = createContext<ThemeColorContextValue | null>(null);

function applyThemeColor(color: ThemeColorPreference) {
  document.documentElement.dataset.themeColor = color;
}

export function ThemeColorProvider({ children }: { children: ReactNode }) {
  const { status } = useSession();
  const [themeColor, setThemeColorState] = useState<ThemeColorPreference>("slate");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    applyThemeColor(themeColor);
  }, [themeColor]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (status === "loading") return;

      if (status !== "authenticated") {
        if (!cancelled) {
          setThemeColorState("slate");
          setLoading(false);
        }
        return;
      }

      setLoading(true);
      try {
        const preference = await getUserPreferenceClient();
        if (!cancelled && isThemeColorPreference(preference.themeColor)) {
          setThemeColorState(preference.themeColor);
        }
      } catch {
        if (!cancelled) {
          setThemeColorState("slate");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [status]);

  // Saves are SERIALISED, latest choice wins. The colour applies the instant
  // it is picked (optimistic); the save is a read-modify-write of the whole
  // prefs blob, so two overlapping saves could land out of order and persist
  // the choice the user moved away from. One save in flight at a time; a pick
  // made meanwhile replaces whatever was waiting, and is saved next.
  const desiredRef = useRef<ThemeColorPreference | null>(null);
  const savingRef = useRef<Promise<void> | null>(null);

  const setThemeColor = useCallback(async (nextColor: ThemeColorPreference) => {
    setThemeColorState(nextColor);
    desiredRef.current = nextColor;
    if (savingRef.current) return savingRef.current;
    savingRef.current = (async () => {
      while (desiredRef.current !== null) {
        const color = desiredRef.current;
        desiredRef.current = null;
        try {
          await patchUserPreferenceClient({ themeColor: color });
        } catch {
          // Keep optimistic UI value; a refresh will rehydrate DB value.
        }
      }
    })().finally(() => {
      savingRef.current = null;
    });
    return savingRef.current;
  }, []);

  const value = useMemo<ThemeColorContextValue>(
    () => ({
      themeColor,
      setThemeColor,
      loading
    }),
    [loading, setThemeColor, themeColor]
  );

  return <ThemeColorContext.Provider value={value}>{children}</ThemeColorContext.Provider>;
}

export function useThemeColor() {
  const context = useContext(ThemeColorContext);
  if (!context) {
    throw new Error("useThemeColor must be used within ThemeColorProvider.");
  }
  return context;
}
