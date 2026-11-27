"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MediaLinks } from "@/dto/form/question-config";

// Links to a form's pictures, by file id, for everything rendered inside:
// question and option pictures, blocks, the cover. The API sends them with
// the form; the builder adds pictures uploaded since, shown from memory.
interface MediaContextValue {
  url: (fileId: number | null | undefined) => string | null;
  remember: (fileId: number, url: string) => void;
}

const MediaContext = createContext<MediaContextValue>({ url: () => null, remember: () => {} });

export function MediaScope({ links, children }: { links?: MediaLinks | null; children: ReactNode }) {
  const [local, setLocal] = useState<Record<string, string>>({});
  const created = useRef<string[]>([]);

  // object URLs of uploads are released when the page goes
  useEffect(() => () => created.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const remember = useCallback((fileId: number, url: string) => {
    if (url.startsWith("blob:")) created.current.push(url);
    setLocal((prev) => ({ ...prev, [String(fileId)]: url }));
  }, []);

  const value = useMemo<MediaContextValue>(
    () => ({
      url: (fileId) => (fileId ? local[String(fileId)] ?? links?.[String(fileId)] ?? null : null),
      remember,
    }),
    [links, local, remember]
  );
  return <MediaContext.Provider value={value}>{children}</MediaContext.Provider>;
}

export function useMedia(): MediaContextValue {
  return useContext(MediaContext);
}
