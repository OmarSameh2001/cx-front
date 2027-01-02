"use client";

import type { ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { LoadingLabel } from "@/components/loading/loading-label";
import { button } from "@/components/workflow/canvas/styles";
import { BackToList, PageMessage } from "./page-message";
import type { Opened } from "./use-opened";

/** A page that only shows something: its loading, missing and failed states, its name and a note. */
export function OpenedPage<T extends { name: string }>({
  opened, retry, gone, note, children,
}: {
  opened: Opened<T>;
  retry: () => void;
  gone: { title: string; body: string };
  note: (read: T) => string;
  children: (read: T) => ReactNode;
}) {
  const t = useTranslations("visualisation.dashboard");
  const tc = useTranslations("common");
  if (opened.state === "gone") return <PageMessage {...gone} />;
  if (opened.state === "failed") {
    return (
      <PageMessage title={t("loadFailed")} body={opened.message}>
        <button type="button" className={button} onClick={retry}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {tc("retry")}
        </button>
      </PageMessage>
    );
  }
  if (opened.state === "loading") {
    return (
      <div className="flex min-h-screen min-w-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  const { read } = opened;
  return (
    <div className="flex min-h-screen min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      <BackToList />
      <header>
        <h1 className="text-xl font-semibold break-words text-foreground"><bdi>{read.name}</bdi></h1>
        <p className="text-sm text-muted-foreground">{note(read)}</p>
      </header>
      {children(read)}
    </div>
  );
}
