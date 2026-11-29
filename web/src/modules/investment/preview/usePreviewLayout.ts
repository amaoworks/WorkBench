import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { apiValidated } from "../../../shared/api";
import { loadPreferences } from "../../../../../internal/modules/investment/chart/preferences.js";
import { emptyLayout, previewLayoutName, savedPreviewLayoutSchema, type PreviewLayout } from "./layoutSchema";
import { errorMessage, type SaveIssue } from "./queries";

const legacyEntry = z.object({
  entries: z.object({ layout: z.object({ revision: z.int().positive(), value: z.unknown() }).optional() }),
});

export async function readLegacyLayout(signal: AbortSignal) {
  const response = await apiValidated("/api/modules/investment/preferences?name=layout", legacyEntry, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  const entry = response.entries.layout;
  return entry && entry.value != null ? entry : undefined;
}

export function usePreviewLayout() {
  const store = useRef<Awaited<ReturnType<typeof loadPreferences>> | null>(null);
  const [layout, setLayout] = useState<PreviewLayout>();
  const [readError, setReadError] = useState("");
  const [saveIssue, setSaveIssue] = useState<SaveIssue | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const identityLost = () => {
      active = false;
      store.current?.discard();
      store.current = null;
      setLayout(undefined);
    };
    window.addEventListener("terminal:identity-lost", identityLost);
    void loadPreferences({ name: previewLayoutName, report: issue => { if (active) setSaveIssue(issue); } }).then(result => {
      if (!active) return;
      const saved = savedPreviewLayoutSchema.nullish().parse(result.get(previewLayoutName));
      store.current = result;
      setLayout(saved ?? emptyLayout);
    }).catch(error => { if (active) setReadError(errorMessage(error)); });
    return () => {
      active = false;
      window.removeEventListener("terminal:identity-lost", identityLost);
      store.current?.leave();
      store.current = null;
    };
  }, [attempt]);

  function save(next: PreviewLayout) {
    if (!store.current) return;
    store.current.set(previewLayoutName, next);
    setLayout(next);
  }

  function reload() {
    store.current?.discard();
    store.current = null;
    setLayout(undefined);
    setReadError("");
    setSaveIssue(null);
    setAttempt(value => value + 1);
  }

  return { layout, readError, saveIssue, save, reload, retry: () => void store.current?.retry() };
}
