"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";

// The answers given so far, for a question that depends on an earlier one:
// a city picker that follows a country question (T2.10.10). Set once around
// the answer fields instead of threading answers through props.
type AnswerOf = (key: string) => unknown;

const AnswersContext = createContext<AnswerOf>(() => undefined);

export function AnswersScope({
  fields,
  answers,
  children,
}: {
  fields: { id: number; key?: string | null }[];
  answers: Record<string, unknown>;
  children: ReactNode;
}) {
  const answerOf = useMemo(() => {
    const ids = new Map(fields.filter((f) => f.key).map((f) => [f.key as string, f.id]));
    return (key: string) => {
      const id = ids.get(key);
      return id == null ? undefined : answers[String(id)];
    };
  }, [fields, answers]);
  return <AnswersContext.Provider value={answerOf}>{children}</AnswersContext.Provider>;
}

export function useAnswerOf(): AnswerOf {
  return useContext(AnswersContext);
}
