"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import type { Target } from "@/components/data-tables/use-targets";
import { tableIdsOf, type Tables } from "@/components/workflow/settings/row-values";
import type { WorkflowDocument } from "@/dto/workflow/document";
import type { WorkflowFormFields, WorkflowRead, WorkflowReferences } from "@/dto/workflow/workflow";
import { DataTableService } from "@/services/data-table/data-tables";
import { HttpError } from "@/services/http";
import { WorkflowService } from "@/services/workflow/workflows";
import { useBuilderHistory } from "@/utils/form/use-builder-history";
import { showErrorToast } from "@/utils/toaster/toaster";
import { emptyDocument } from "@/utils/workflow/document-edit";
import {
  draftKey, draftOf, payloadOf, sameDraft, storedKey, type DraftPayload, type WorkflowDraft,
} from "@/utils/workflow/draft";
import { signedInUserId } from "./use-account-changed";

const service = new WorkflowService();
const dataTables = new DataTableService();

export type Gone = "notFound" | "forbidden";

/** Why nothing of the workflow may be shown any more; null: another failure. */
function goneFor(e: unknown): Gone | null {
  if (!(e instanceof HttpError)) return null;
  // 422: an id no workflow can have
  if (e.status === 404 || e.status === 422) return "notFound";
  return e.status === 403 ? "forbidden" : null;
}

export type SaveState =
  | { kind: "idle" }
  // `key`: the draft that wasn't saved, which isn't tried again by itself
  | { kind: "failed"; message: string; key: string }
  // someone else changed the draft: nothing is saved until it is loaded again
  | { kind: "conflict" };

export type PublishResult = "published" | "nothing" | "refused" | "unsaved" | "failed";

const NOTHING: WorkflowDraft = { name: "", description: "", document: emptyDocument() };
/** The answer never came: the server may have done it, or not. */
const isLost = (e: unknown): boolean => e instanceof HttpError && (e.status === 0 || e.status >= 500);
/** The page no longer shows what was about to be published. */
const PAGE_MOVED_ON = new Error("the page moved on");

const NO_NAMES: WorkflowReferences = { forms: {}, roles: {}, units: {}, employees: {}, workflows: {}, tables: {} };

/**
 * A workflow's draft on the page: loading it, its 20 steps of undo, saving by
 * itself, publishing and retiring (T3.7.2, T3.7.4). All of it lives in this
 * component's memory: the editor is keyed by the person and the workflow, so
 * another workflow starts from nothing, and what still comes back for this
 * one is dropped (`alive`). Edits not saved yet are sent on the way out.
 */
export function useWorkflowDraft({
  id, userId, canEdit, onGone,
}: {
  id: number;
  userId: number | undefined;
  canEdit: boolean;
  onGone: (why: Gone) => void;
}) {
  const t = useTranslations("workflowCanvas");
  const [draft, setDraft] = useState<WorkflowDraft>(NOTHING);
  const [workflow, setWorkflow] = useState<WorkflowRead | null>(null);
  const [references, setReferences] = useState<WorkflowReferences>(NO_NAMES);
  const [load, setLoad] = useState<{ times: number; state: "loading" | "ready" | "failed"; message: string }>({
    times: 0, state: "loading", message: "",
  });
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });
  const [working, setWorking] = useState<"publish" | "retire" | null>(null);

  // the page is still on this workflow
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // what the server holds, as last read or saved; kept here and not only in
  // the state, so a save waiting its turn takes the newest etag
  const server = useRef<WorkflowRead | null>(null);
  const savedKey = useRef<string | null>(null);
  const stopped = useRef(false);
  // the drafts sent since the last answer: any of them may be what the server holds
  const unanswered = useRef(new Set<string>());
  // the edits were let go, or this person may no longer see the workflow
  const noLastSave = useRef(false);
  const gone = (why: Gone) => {
    noLastSave.current = true;
    onGone(why);
  };

  const ready = load.state === "ready";
  const saveByItself = useRef<() => void>(() => {});
  const history = useBuilderHistory({
    snapshot: draft,
    keyOf: draftKey,
    apply: setDraft,
    save: () => saveByItself.current(),
    // the API refuses an empty name, so that waits until there is one
    autosave:
      canEdit && ready && !saving && working === null && draft.name.trim() !== "" && saveState.kind !== "conflict" &&
      !(saveState.kind === "failed" && saveState.key === draftKey(draft)),
  });
  const { markLoaded, markSaved } = history;
  // undone back to what is saved: there is nothing left that couldn't be
  if (saveState.kind === "failed" && !history.dirty) setSaveState({ kind: "idle" });

  const current = useRef(draft);
  useEffect(() => {
    current.current = draft;
  });

  // ── loading ───────────────────────────────────────────────────────────────

  const loaded = useEffectEvent((read: WorkflowRead, names: WorkflowReferences | null) => {
    const next = draftOf(read);
    server.current = read;
    savedKey.current = draftKey(next);
    stopped.current = false;
    unanswered.current.clear();
    markLoaded();
    setDraft(next);
    setWorkflow(read);
    setReferences(names ?? NO_NAMES);
    setSaveState({ kind: "idle" });
    setLoad((l) => ({ ...l, state: "ready", message: "" }));
    if (!names) showErrorToast(t("load.namesFailed"));
  });
  const notLoaded = useEffectEvent((e: unknown) => {
    const why = goneFor(e);
    if (why) return gone(why);
    setLoad((l) => ({ ...l, state: "failed", message: e instanceof Error ? e.message : t("load.failed") }));
  });
  useEffect(() => {
    let cancelled = false;
    // the names can't be read: the steps still can
    Promise.all([service.getById(id), service.references(id).catch(() => null)])
      .then(([read, names]) => !cancelled && loaded(read, names))
      .catch((e) => !cancelled && notLoaded(e));
    return () => {
      cancelled = true;
    };
  }, [id, load.times]);

  /** Reads it again: what is on the page and not saved is lost. */
  const reload = () => {
    setDraft(NOTHING);
    setWorkflow(null);
    setLoad((l) => ({ times: l.times + 1, state: "loading", message: "" }));
  };

  // ── writing: one at a time, each over the newest etag ─────────────────────

  const queue = useRef<Promise<unknown>>(Promise.resolve());
  function inTurn<T>(job: () => Promise<T>, otherwise: T): Promise<T> {
    const run = queue.current.then(() => (alive.current ? job() : otherwise));
    queue.current = run.catch(() => undefined);
    return run;
  }

  const stop = () => {
    stopped.current = true;
    setSaveState({ kind: "conflict" });
  };

  const took = (read: WorkflowRead) => {
    server.current = read;
    setWorkflow(read);
  };

  /**
   * A write with the etag last read. When the answer to one was lost on the
   * way it may have gone through, and the next is refused as if someone else
   * had changed the draft: if the server holds just what was sent, it was us.
   * `call` is then made again, over what the server holds.
   */
  async function write(call: (etag: string) => Promise<WorkflowRead>, leaves: DraftPayload | WorkflowRead): Promise<WorkflowRead> {
    try {
      const done = await call(server.current!.draft_etag);
      unanswered.current.clear();
      return done;
    } catch (e) {
      if (e instanceof HttpError && e.code === "workflows.draft_changed" && unanswered.current.size > 0) {
        const now = await service.getById(id);
        if (unanswered.current.has(storedKey(now))) {
          unanswered.current.clear();
          took(now);
          return write(call, leaves);
        }
      }
      if (isLost(e)) unanswered.current.add(storedKey(leaves));
      throw e;
    }
  }

  /** True when the draft is saved as it is on the page. */
  async function send(): Promise<boolean> {
    const sent = current.current;
    const key = draftKey(sent);
    if (!server.current || stopped.current) return false;
    if (key === savedKey.current) return true;
    if (!canEdit || !sent.name.trim()) return false;
    setSaving(true);
    try {
      const payload = payloadOf(sent);
      const saved = await write((etag) => service.update(id, payload, etag), payload);
      savedKey.current = key;
      took(saved);
      markSaved(key);
      setSaveState({ kind: "idle" });
      return true;
    } catch (e) {
      if (isLost(e)) {
        // nobody knows what is saved now, so whatever the page holds isn't ("" is no draft's key)
        savedKey.current = null;
        markSaved("");
      }
      if (e instanceof HttpError && e.status === 404) gone("notFound");
      else if (e instanceof HttpError && e.code === "workflows.draft_changed") stop();
      else setSaveState({ kind: "failed", message: e instanceof Error ? e.message : t("save.failed"), key });
      return false;
    } finally {
      setSaving(false);
    }
  }

  const save = () => inTurn(send, false);
  useEffect(() => {
    saveByItself.current = () => void save();
  });

  // The way out with edits not saved yet: the browser's Back, or a link that
  // isn't one. They are sent once more, after what is on its way and over its
  // etag, and whatever comes back is dropped. Never as somebody else.
  const saveOnLeaving = useEffectEvent(() => {
    const mine = () => !noLastSave.current && signedInUserId() === userId;
    if (!mine() || stopped.current || !server.current || draftKey(current.current) === savedKey.current) return;
    void queue.current.then(() => (mine() ? send() : false));
  });
  useEffect(() => () => saveOnLeaving(), []);

  /** Saves what isn't saved, then publishes that. */
  async function publish(): Promise<PublishResult> {
    setWorking("publish");
    const result = await inTurn<PublishResult>(async () => {
      const saved = await send();
      if (!alive.current) return "failed";
      if (!saved) return "unsaved";
      const before = server.current!;
      if (before.status === "live" && !before.has_unpublished_changes) return "nothing";
      try {
        const done = await write((etag) => {
          // over another etag than the one just saved, only what the person sees
          if (server.current !== before && !sameDraft(server.current!, payloadOf(current.current))) throw PAGE_MOVED_ON;
          return service.publish(id, etag);
        }, before);
        took(done);
        return alive.current ? "published" : "failed";
      } catch (e) {
        if (e === PAGE_MOVED_ON) return "unsaved";
        const code = e instanceof HttpError ? e.code : undefined;
        if (code === "workflows.not_publishable") return "refused";
        if (code === "workflows.nothing_to_publish") return "nothing";
        if (code === "workflows.draft_changed") stop();
        else if (e instanceof HttpError && e.status === 404) gone("notFound");
        else if (alive.current) showErrorToast(e instanceof Error ? e.message : t("publish.failed"));
        return "failed";
      }
    }, "failed");
    if (alive.current) setWorking(null);
    return result;
  }

  /** Why it failed, or null. Retiring takes no etag, so another person's
   * newer draft shows only in the answer, and is never saved over. */
  async function retire(): Promise<string | null> {
    setWorking("retire");
    const failed = await inTurn<string | null>(async () => {
      const before = server.current!;
      try {
        const done = await service.retire(id);
        if (sameDraft(done, before)) {
          took(done);
        } else {
          setWorkflow({ ...before, status: done.status });
          stop();
        }
        return null;
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) gone("notFound");
        if (isLost(e)) unanswered.current.add(storedKey(before));
        return e instanceof Error ? e.message : t("retire.failed");
      }
    }, t("retire.failed"));
    if (alive.current) setWorking(null);
    return failed;
  }

  // ── what the trigger's form asks ──────────────────────────────────────────

  const trigger = draft.document.nodes.find((n) => n.type === "trigger");
  const formId = trigger?.type === "trigger" ? trigger.config.form_id : null;
  const [form, setForm] = useState<{ id: number; fields: WorkflowFormFields | null } | null>(null);
  const formFailed = useEffectEvent((e: unknown) => {
    // 404: it isn't published
    if (!(e instanceof HttpError && e.status === 404)) showErrorToast(e instanceof Error ? e.message : t("load.formFailed"));
  });
  useEffect(() => {
    if (formId === null) return;
    let cancelled = false;
    service
      .formFields(formId)
      .then((fields) => !cancelled && setForm({ id: formId, fields }))
      .catch((e) => {
        if (cancelled) return;
        setForm({ id: formId, fields: null });
        formFailed(e);
      });
    return () => {
      cancelled = true;
    };
  }, [formId]);

  // ── what the forms filled in on the way ask ───────────────────────────────

  const [stepForms, setStepForms] = useState<Record<number, WorkflowFormFields>>({});
  const askedForms = useRef(new Set<number>());
  const stepFormIds = [
    ...new Set(draft.document.nodes.flatMap((n) => (n.type === "form" && n.config.form_id !== null ? [n.config.form_id] : []))),
  ].join(",");
  useEffect(() => {
    const ids = stepFormIds.split(",").filter(Boolean).map(Number).filter((x) => !askedForms.current.has(x));
    if (ids.length === 0) return;
    ids.forEach((x) => askedForms.current.add(x));
    void Promise.allSettled(ids.map((x) => service.formFields(x))).then((answers) => {
      if (!alive.current) return;
      const read = answers.flatMap((a) => (a.status === "fulfilled" ? [[a.value.form_id, a.value] as const] : []));
      if (read.length > 0) setStepForms((forms) => ({ ...forms, ...Object.fromEntries(read) }));
      // said once, however many there are
      const failed = answers.find((a) => a.status === "rejected" && !(a.reason instanceof HttpError && a.reason.status === 404));
      if (failed?.status === "rejected") formFailed(failed.reason);
    });
  }, [stepFormIds]);

  // ── the tables of the table steps, and those their links name ─────────────

  const [tables, setTables] = useState<Tables>({});
  const askedTables = useRef(new Set<number>());
  const tableIds = tableIdsOf(draft.document, tables).join(",");
  useEffect(() => {
    for (const tableId of tableIds.split(",").filter(Boolean).map(Number)) {
      if (askedTables.current.has(tableId)) continue;
      askedTables.current.add(tableId);
      void dataTables
        .getById(tableId)
        .then((read): Target => read)
        .catch((e): Target => {
          // not theirs to read, or gone: the same to them
          if (e instanceof HttpError && (e.status === 404 || e.status === 403)) return "hidden";
          askedTables.current.delete(tableId);
          return "failed";
        })
        .then((target) => {
          if (alive.current) setTables((all) => ({ ...all, [tableId]: target }));
        });
    }
  }, [tableIds]);

  return {
    draft,
    setDraft,
    /** Changes the document; the same one back is no change. */
    edit: (change: (document: WorkflowDocument) => WorkflowDocument) =>
      setDraft((d) => {
        const document = change(d.document);
        return document === d.document ? d : { ...d, document };
      }),
    workflow,
    load,
    reload,
    history,
    saving,
    saveState,
    save,
    /** false once the person left: nothing more is said about this workflow */
    onPage: () => alive.current,
    /** the person chose to leave without their edits */
    discard: () => {
      noLastSave.current = true;
    },
    gone,
    working,
    publish,
    retire,
    references,
    addReference: (kind: keyof WorkflowReferences, refId: number, name: string) =>
      setReferences((r) => ({ ...r, [kind]: { ...r[kind], [refId]: name } })),
    formFields: form !== null && form.id === formId ? form.fields : null,
    /** By form id; one that isn't there yet, or couldn't be read, is missing. */
    stepForms,
    /** By id; one still being read is missing. */
    tables,
  };
}
export type WorkflowDraftState = ReturnType<typeof useWorkflowDraft>;
