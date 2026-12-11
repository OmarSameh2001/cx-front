"use client";

import { formatDateTime } from "@/utils/helper/dates";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Home, Loader2, Save } from "lucide-react";
import QuestionCard, { questionNumbers } from "@/components/form/answer/question-card";
import { BrandBar, CoverImage, ThemedPage } from "@/components/form/answer/form-theme";
import { MediaScope } from "@/components/form/media/media-context";
import { UploadScope } from "@/components/form/answer/upload-context";
import { AnswersScope } from "@/components/form/answer/answers-context";
import ProgressBar from "@/components/form/answer/progress-bar";
import EndingScreen from "@/components/form/answer/ending-screen";
import { useContentDirection, useFormLanguage } from "@/components/form/answer/form-language";
import CaptchaWidget from "@/components/form/answer/captcha-widget";
import type { FormFieldRead } from "@/dto/form/form";
import type { PublicForm, PublicFormField, PublicSubmitRequest, PublicSubmitResponse } from "@/dto/public/public";
import { PublicService } from "@/services/public/public";
import {
  showErrorToast,
  showSuccessToast,
  showWarningToast,
} from "@/utils/toaster/toaster";
import { HttpError } from "@/services/http";
import { firstProblem, showQuestion, type AnswerProblem } from "@/utils/form/answer-check";
import { useQuestionSteps } from "@/utils/form/use-question-steps";
import { useAnswerCheck } from "@/utils/form/use-answer-check";
import { orderedSections, walk, withRequired } from "@/utils/form/logic";
import { useSectionPager } from "@/utils/form/use-section-pager";
import {
  clearPublicProgress,
  publicProgressKey,
  readPublicProgress,
  writePublicProgress,
} from "@/utils/form/progress-storage";
import { progressOf } from "@/utils/form/progress";
import { plainDigits } from "@/utils/form/digits";
import { linkParam, respondentId } from "@/utils/form/respondent-id";
import { AuthValidator } from "@/utils/validator/auth";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { LanguageSwitch } from "@/components/language-switch/language-switch";
import { LoadingLabel } from "@/components/loading/loading-label";

const publicService = new PublicService();
const NO_FIELDS: PublicFormField[] = [];

function toAnswerField(f: PublicFormField): FormFieldRead {
  return {
    id: f.id,
    key: f.key ?? String(f.id),
    question: f.question,
    type: f.type as FormFieldRead["type"],
    options: f.options ?? null,
    right_answer: null,
    order: f.order,
    help_text: f.help_text ?? null,
    is_required: f.is_required,
    score_weight: 0,
    config: f.config ?? null,
  };
}

// refusals that can mean the form isn't the one the page shows any more
const STALE_FORM = new Set(["submissions.field_required", "submissions.answer_invalid"]);

function sameQuestions(a: PublicFormField[], b: PublicFormField[]): boolean {
  const text = (fields: PublicFormField[]) =>
    JSON.stringify(
      [...fields]
        .sort((x, y) => x.id - y.id)
        .map((f) => [f.id, f.type, f.question, [...(f.options ?? [])].sort(), f.is_required, f.visible_if ?? null, f.config ?? null])
    );
  return text(a) === text(b);
}

// fill: a new response (or a saved draft carried on); edit: changing a
// submitted response through its edit link (T2.2.11)
type Mode = "fill" | "edit";

// What the link says to do, read once: a resume link, an edit link, a
// prefilled link, or an assigned customer's personal link (T2.5.7)
interface LinkIntent {
  resume: string | null;
  edit: string | null;
  prefill: string | null;
  invite: string | null;
}

function absoluteLink(token: string, param: string, value: string): string {
  return `${window.location.origin}/public/form/${encodeURIComponent(token)}?${param}=${encodeURIComponent(value)}`;
}

/** The public form on a kiosk tablet (T2.10.18): its own load and send (the
 * send may queue the answers offline and return null), no drafts, edit
 * links or CAPTCHA, and the kiosk page starts it again once done. */
export interface KioskMode {
  load: () => Promise<PublicForm>;
  submit: (payload: PublicSubmitRequest) => Promise<PublicSubmitResponse | null>;
  onDone: () => void;
}

export function PublicFormView({ token, kiosk }: { token: string; kiosk?: KioskMode }) {
  const t = useTranslations("publicForm");
  const tv = useTranslations("validation");
  const tc = useTranslations("common");
  const tf = useTranslations("forms");
  const locale = useLocale();
  const { fixed: formLanguage, use: showLanguage, choose: chooseLanguage } = useFormLanguage();
  const dir = useContentDirection();
  // read when a load fails, so a change of language doesn't load the form
  // again and undo what was typed
  const loadFailed = useRef("");
  useEffect(() => {
    loadFailed.current = t("loadFailed");
  }, [t]);

  // read on the first render in the browser; the server only renders "loading"
  const [intent] = useState<LinkIntent>(() =>
    kiosk
      ? { resume: null, edit: null, prefill: null, invite: null }
      : {
          resume: linkParam("resume"),
          edit: linkParam("edit"),
          prefill: linkParam("prefill"),
          invite: linkParam("invite"),
        }
  );
  const [mode, setMode] = useState<Mode>("fill");
  const [loadedForm, setForm] = useState<PublicForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [answers, setAnswers] = useState<Record<string, unknown>>({});

  // the consent notice's tick box (T2.11.10)
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [done, setDone] = useState<PublicSubmitResponse | null>(null);
  // save and continue later (T2.2.5)
  const [resumeToken, setResumeToken] = useState<string | null>(null);
  const [savedLink, setSavedLink] = useState<{ url: string; expiresAt: string } | null>(null);
  // CAPTCHA (T2.2.6): tokens work once, so the widget renews after each send
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);

  // which questions are shown and where the path goes (E2.3)
  const logicPath = useMemo(
    () =>
      walk(
        { sections: loadedForm?.sections, fields: loadedForm?.fields ?? NO_FIELDS },
        answers,
        loadedForm?.hidden,
        loadedForm?.respondent
      ),
    [loadedForm?.sections, loadedForm?.fields, loadedForm?.hidden, loadedForm?.respondent, answers]
  );
  // the form as answered: a question a `required_if` rule holds for is required (T2.11.14)
  const form = useMemo(
    () => (loadedForm ? { ...loadedForm, fields: withRequired(loadedForm.fields, logicPath) } : null),
    [loadedForm, logicPath]
  );
  // one section per page, following the routes
  const paged = (form?.sections?.length ?? 0) > 0;
  const pager = useSectionPager(
    paged ? form!.sections! : null,
    logicPath,
    form?.fields ?? NO_FIELDS
  );
  const onFirstPage = !pager.canGoBack;
  const { check, problemOf } = useAnswerCheck<PublicFormField>();
  const restorePath = pager.restore;
  const progressKey = publicProgressKey(token);
  const anonymous = !!form?.anonymous;
  // a personal link names the customer: no details to type (T2.5.7)
  const invited = !!form?.invite && !anonymous && mode === "fill";
  // a draft passed the check when it was first saved; edits come with their link
  const needsCaptcha = !!form?.captcha && mode === "fill" && !resumeToken && !kiosk;

  // one question per screen (T2.10.12): the details get a screen of their
  // own first, then each question along the path, sections or not
  const onePerScreen = form?.layout === "one_per_screen";
  const steps = useQuestionSteps(form?.fields ?? NO_FIELDS, paged, logicPath);
  const needDetails = !anonymous && !invited && mode === "fill";
  const [detailsDone, setDetailsDone] = useState(false);
  const onDetailsScreen = onePerScreen && needDetails && !detailsDone;
  const restoreStep = steps.restore;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (intent.edit) {
          const res = await publicService.getResponse(token, intent.edit);
          if (cancelled) return;
          await showLanguage(res.form.language);
          if (cancelled) return;
          setMode("edit");
          setForm(res.form);
          setAnswers(res.answers);
          return;
        }
        if (intent.resume) {
          const draft = await publicService.getDraft(token, intent.resume);
          if (cancelled) return;
          await showLanguage(draft.form.language);
          if (cancelled) return;
          setResumeToken(intent.resume);
          setForm(draft.form);
          setAnswers(draft.answers);
          setEmail(draft.customer?.email ?? "");
          setFirstName(draft.customer?.first_name ?? "");
          setLastName(draft.customer?.last_name ?? "");
          setPhone(draft.customer?.phone ?? "");
          return;
        }
        // a refresh puts the respondent back where they were, in the same order
        // a kiosk starts afresh for each person
        const saved = kiosk ? null : readPublicProgress(progressKey);
        const f = kiosk
          ? await kiosk.load()
          : await publicService.getForm(token, { attempt: saved?.attempt, prefill: intent.prefill, invite: intent.invite });
        if (cancelled) return;
        await showLanguage(f.language);
        if (cancelled) return;
        setForm(saved?.started ? { ...f, started: saved.started } : f);
        if (saved) {
          setEmail(saved.email);
          setFirstName(saved.firstName);
          setLastName(saved.lastName);
          setPhone(saved.phone);
          setAnswers(saved.answers);
          restorePath(saved.path);
          if (saved.step != null) {
            restoreStep(saved.step);
            setDetailsDone(true);
          }
        } else if (f.prefill_answers) {
          setAnswers(f.prefill_answers);
        }
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : loadFailed.current);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [intent, token, progressKey, restorePath, restoreStep, showLanguage, kiosk]);

  // keep unsent progress through a refresh; cleared once submitted. A
  // resumed draft and an edit reload from the server instead.
  const pathKey = pager.path.join(",");
  useEffect(() => {
    if (!form || done || mode !== "fill" || resumeToken || kiosk || form.availability !== "open") return;
    writePublicProgress(progressKey, {
      email,
      firstName,
      lastName,
      phone,
      answers,
      path: pathKey ? pathKey.split(",").map(Number) : [],
      attempt: form.attempt ?? null,
      started: form.started ?? null,
      step: onePerScreen && !onDetailsScreen ? steps.index : null,
    });
  }, [form, done, mode, resumeToken, kiosk, progressKey, email, firstName, lastName, phone, answers, pathKey, onePerScreen, onDetailsScreen, steps.index]);

  const updateAnswer = (id: number, v: unknown) =>
    setAnswers((prev) => ({ ...prev, [String(id)]: v }));

  const progress = useMemo(
    () => (form?.show_progress ? progressOf(form.fields, answers, logicPath.shown) : null),
    [form, answers, logicPath]
  );

  // details live on the first page only, so send the respondent there to fix them
  function backToDetails() {
    pager.reset();
    setDetailsDone(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function detailsInvalid() {
    if (anonymous || invited || mode === "edit") return false;
    if (!email.trim() || !firstName.trim() || !lastName.trim()) {
      showErrorToast(t("fillDetails"));
      return true;
    }
    const emailError = AuthValidator.email(email);
    if (emailError) {
      showErrorToast(tv(emailError));
      return true;
    }
    return false;
  }

  // answers only count on the sections the respondent goes through, and
  // only for the questions shown
  function answersOk(sectionIds: number[] | null) {
    if (!form) return false;
    const page = (f: PublicFormField) => (sectionIds && f.section_id != null ? sectionIds.indexOf(f.section_id) : 0);
    const asked = form.fields
      .filter((f) => logicPath.shown.has(f.id) && (!sectionIds || f.section_id != null) && page(f) >= 0)
      .sort((a, b) => page(a) - page(b) || a.order - b.order);
    if (onePerScreen) {
      // to the screen of the first question to fix
      const found = firstProblem(asked, answers);
      if (found) steps.goToField(found.field.id);
      return check(asked, answers);
    }
    return check(asked, answers, sectionIds ? pager.goTo : undefined);
  }

  // one question per screen: Next checks the question on it, then moves on
  function nextScreen() {
    if (onDetailsScreen) {
      if (detailsInvalid()) return;
      setDetailsDone(true);
      const first = steps.steps[0]?.question;
      if (first) showQuestion(first.id);
      return;
    }
    const current = steps.step.question;
    if (current && !check([current], answers)) return;
    steps.next();
    const next = steps.steps[steps.index + 1]?.question;
    if (next) showQuestion(next.id);
  }

  function previousScreen() {
    if (steps.isFirst) {
      if (needDetails) setDetailsDone(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    steps.back();
    const before = steps.steps[steps.index - 1]?.question;
    if (before) showQuestion(before.id);
  }

  function goNext() {
    if (!pager.current) return;
    if (onFirstPage && detailsInvalid()) return;
    if (!answersOk([pager.current.id])) return;
    pager.goNext();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function goBack() {
    pager.goBack();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const renewCaptcha = useCallback(() => {
    setCaptchaToken(null);
    setCaptchaKey((k) => k + 1);
  }, []);

  function captchaMissing() {
    if (needsCaptcha && !captchaToken) {
      showErrorToast(t("captchaNeeded"));
      return true;
    }
    return false;
  }

  const draftCustomer = () =>
    anonymous
      ? null
      : {
          email: email.trim() || null,
          first_name: firstName.trim() || null,
          last_name: lastName.trim() || null,
          phone: phone.trim() || null,
        };

  async function saveForLater() {
    if (!form) return;
    if (!resumeToken && captchaMissing()) return;
    setSavingDraft(true);
    try {
      const saved = resumeToken
        ? await publicService.updateDraft(token, resumeToken, { customer: invited ? null : draftCustomer(), answers })
        : await publicService.saveDraft(token, {
            customer: invited ? null : draftCustomer(),
            answers,
            prefill: intent?.prefill,
            invite: invited ? intent?.invite : null,
            attempt: form.attempt,
            started: form.started,
            device_id: anonymous ? respondentId() : null,
            captcha_token: captchaToken,
          });
      setResumeToken(saved.resume_token);
      setSavedLink({ url: absoluteLink(token, "resume", saved.resume_token), expiresAt: saved.expires_at });
      // the server keeps it now; this tab's copy would only go stale
      clearPublicProgress(progressKey);
      showSuccessToast(t("draftSaved"));
    } catch (e) {
      showErrorToast(e instanceof Error ? e.message : t("draftSaveFailed"));
    } finally {
      setSavingDraft(false);
      if (needsCaptcha) renewCaptcha();
    }
  }

  // Answers the page was happy with and the API wasn't: the form may have
  // been published again since it was opened. True when it was, and the new
  // one is shown with the answers that still fit.
  async function showNewVersion(): Promise<boolean> {
    if (!form || mode !== "fill" || resumeToken) return false;
    try {
      // the same attempt: shuffled options (and their pictures) in the same order
      const fresh = await publicService.getForm(token, {
        attempt: form.attempt, prefill: intent.prefill, invite: intent.invite,
      });
      if (fresh.availability !== "open" || sameQuestions(loadedForm?.fields ?? form.fields, fresh.fields)) return false;
      setForm({ ...fresh, started: form.started });
      pager.reset();
      showWarningToast(t("formUpdated"));
      window.scrollTo({ top: 0, behavior: "smooth" });
      return true;
    } catch {
      return false;
    }
  }

  async function handleSubmit() {
    if (!form) return;
    if (detailsInvalid()) {
      if (!onFirstPage) backToDetails();
      return;
    }
    // one question per screen goes through the whole path, not page by page
    if (!answersOk(paged ? (onePerScreen ? logicPath.sections ?? [] : pager.path) : null)) return;
    if (captchaMissing()) return;
    if (mode === "fill" && form.consent?.required && !consent) {
      showErrorToast(tf("consentNeeded"));
      return;
    }
    setSubmitting(true);
    try {
      const send = (payload: PublicSubmitRequest) =>
        kiosk
          ? kiosk.submit(payload).then((r) => r ?? { submission_id: 0, ending: null })
          : publicService.submit(token, payload);
      const result =
        mode === "edit" && intent?.edit
          ? await publicService.editResponse(token, intent.edit, answers)
          : await send({
              customer: anonymous || invited
                ? null
                : {
                    email: email.trim(),
                    first_name: firstName.trim(),
                    last_name: lastName.trim(),
                    phone: phone.trim() || null,
                  },
              answers,
              prefill: intent?.prefill,
              invite: invited ? intent?.invite : null,
              attempt: form.attempt,
              started: form.started,
              device_id: anonymous ? respondentId() : null,
              captcha_token: needsCaptcha ? captchaToken : null,
              resume_token: resumeToken,
              consent: form.consent ? consent : undefined,
              locale,
            });
      showSuccessToast(mode === "edit" ? t("changesSaved") : t("thanks"));
      clearPublicProgress(progressKey);
      setDone(result);
    } catch (e) {
      if (e instanceof HttpError && STALE_FORM.has(e.code ?? "") && (await showNewVersion())) return;
      showErrorToast(e instanceof Error ? e.message : t("submitFailed"));
      const aboutDetails =
        e instanceof HttpError &&
        e.fields.some((f) => f.startsWith("body.customer"));
      if (aboutDetails && !onFirstPage) backToDetails();
    } finally {
      setSubmitting(false);
      if (needsCaptcha) renewCaptcha();
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      showSuccessToast(t("linkCopied"));
    } catch {
      showErrorToast(t("copyFailed"));
    }
  }

  // a kiosk starts again for the next person after its thank-you screen
  const onKioskDone = kiosk?.onDone;
  useEffect(() => {
    if (done && onKioskDone) onKioskDone();
  }, [done, onKioskDone]);

  const formatDate = (iso: string | null | undefined) =>
    iso ? formatDateTime(iso, locale) : "";

  if (loading) {
    return (
      <div className="flex-1 min-w-0 min-h-screen bg-muted/40 flex items-center justify-center text-sm text-muted-foreground">
        <LoadingLabel label={tc("loading")} />
      </div>
    );
  }
  if (loadError || !form || form.availability === "not_yet_open" || form.availability === "closed") {
    const body = loadError
      ? loadError
      : form?.closed_message
        ? form.closed_message
        : form?.availability === "not_yet_open"
          ? t("notOpenYet", { date: formatDate(form.opens_at) })
          : form?.availability === "closed"
            ? t("closedOn", { date: formatDate(form.closes_at) })
            : t("unavailableBody");
    return (
      <div className="flex-1 min-w-0 min-h-screen bg-muted/40 flex items-center justify-center px-4">
        <div className="max-w-md rounded-lg bg-card text-card-foreground border border-border p-8 text-center">
          <h1 dir="auto" className="text-lg font-semibold text-foreground">
            {form && !loadError ? form.name : t("unavailableTitle")}
          </h1>
          <p dir="auto" className="text-sm text-muted-foreground mt-2 whitespace-pre-line">{body}</p>
          <HomeLink />
        </div>
      </div>
    );
  }

  // a personal link whose customer has used every response the form takes
  if (invited && form.invite && form.invite.answered && form.invite.can_answer === false && !done) {
    return (
      <EndingScreen
        ending={null}
        fallbackTitle={t("alreadyAnsweredTitle")}
        fallbackBody={t("alreadyAnsweredBody", { name: form.invite.first_name })}
      >
        <HomeLink />
      </EndingScreen>
    );
  }

  if (done) {
    const editUrl = done.edit_token ? absoluteLink(token, "edit", done.edit_token) : null;
    return (
      <EndingScreen
        ending={done.ending}
        fallbackTitle={mode === "edit" ? t("changesSavedTitle") : t("submittedTitle")}
        fallbackBody={t("submittedBody")}
      >
        {editUrl && done.editable_until && !kiosk && (
          <LinkBox
            label={t("editLinkHint", { date: formatDate(done.editable_until) })}
            url={editUrl}
            onCopy={() => void copy(editUrl)}
          />
        )}
        {!kiosk && <HomeLink />}
      </EndingScreen>
    );
  }

  const busy = submitting || savingDraft;
  const canSaveForLater = mode === "fill" && !!form.allow_resume && !kiosk;
  // a required notice is accepted before anything else is shown (T2.11.10)
  const consentShown = !!form.consent && mode === "fill";
  const gated = consentShown && !!form.consent?.required && !consent;
  // a copy of the answers goes to the address they give (T2.11.11)
  const receiptNote = !!form.email_receipt && !anonymous && mode === "fill";

  return (
    <MediaScope links={form.media}>
    <ThemedPage theme={form.theme} brand={form.brand}>
      <div className="max-w-3xl mx-auto px-4 py-8 flex flex-col gap-4">
        <BrandBar brand={form.brand} />
        <CoverImage theme={form.theme} />
        <header className="rounded-lg bg-card text-card-foreground border border-border border-t-8 border-t-primary shadow-sm p-6 flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <h1 dir={dir} className="min-w-0 flex-1 break-words text-2xl font-semibold text-foreground">{form.name}</h1>
            <LanguageSwitch compact onChoose={formLanguage ? chooseLanguage : undefined} />
          </div>
          {form.description && (
            <p dir={dir} className="text-sm text-muted-foreground">
              {form.description}
            </p>
          )}
          {mode === "edit" && <p className="text-xs text-muted-foreground">{t("editingResponse")}</p>}
          {anonymous && mode === "fill" && <p className="text-xs text-muted-foreground">{t("anonymousNote")}</p>}
          {receiptNote && <p className="text-xs text-muted-foreground">{tf("emailReceiptNote")}</p>}
          {invited && form.invite && (
            <p className="text-sm text-foreground">
              {t(form.invite.answered ? "inviteAnswered" : "inviteGreeting", { name: form.invite.first_name })}
            </p>
          )}
          {form.subject && (form.subject.employee_name || form.subject.unit_name) && (
            <p className="text-sm text-muted-foreground">
              {t("aboutSubject", {
                about: [form.subject.employee_name, form.subject.unit_name].filter(Boolean).join(" · "),
              })}
            </p>
          )}
          {form.subject_missing && mode === "fill" && (
            <p role="alert" className="text-sm text-destructive">{t("subjectMissing")}</p>
          )}
          {progress != null && <ProgressBar value={progress} />}
        </header>

        {savedLink && (
          <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5">
            <LinkBox
              label={t("resumeLinkHint", { date: formatDate(savedLink.expiresAt) })}
              url={savedLink.url}
              onCopy={() => void copy(savedLink.url)}
            />
          </section>
        )}

        {consentShown && form.consent && (
          <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                data-testid="consent-box"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                disabled={busy}
                className="h-4 w-4 mt-0.5 accent-primary"
              />
              <span dir={dir} className="text-sm text-foreground whitespace-pre-line">
                {form.consent.text}
              </span>
            </label>
          </section>
        )}

        {!gated && (
        <>
        {(onePerScreen ? onDetailsScreen : onFirstPage && needDetails) && (
          <section className="rounded-lg bg-card text-card-foreground border border-border shadow-sm p-5 flex flex-col gap-3">
            <h2 className="text-sm font-medium text-foreground">{t("yourDetails")}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <LabeledInput
                label={t("email")}
                type="email"
                dir="ltr"
                value={email}
                onChange={setEmail}
                required
                disabled={busy}
              />
              <LabeledInput
                label={t("phone")}
                type="tel"
                dir="ltr"
                value={phone}
                onChange={(v) => setPhone(plainDigits(v))}
                disabled={busy}
              />
              <LabeledInput
                label={t("firstName")}
                value={firstName}
                onChange={setFirstName}
                required
                disabled={busy}
              />
              <LabeledInput
                label={t("lastName")}
                value={lastName}
                onChange={setLastName}
                required
                disabled={busy}
              />
            </div>
          </section>
        )}

        {/* Enter in a lone input would otherwise submit natively and reload */}
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            // one question per screen: Enter goes on, except in a long answer
            const target = e.target as HTMLElement;
            if (!onePerScreen || e.key !== "Enter" || target.tagName === "TEXTAREA" || target.tagName === "BUTTON") return;
            e.preventDefault();
            if (!steps.isLast) nextScreen();
          }}
        >
          <UploadScope value={{ kind: "public", token }}>
            <AnswersScope fields={form.fields} answers={answers}>
            {onePerScreen ? (
              !onDetailsScreen && (
                <OneScreen
                  step={steps.step}
                  number={form.hide_question_numbers ? undefined : steps.index + 1}
                  answers={answers}
                  disabled={busy}
                  onAnswer={updateAnswer}
                  problemOf={problemOf}
                />
              )
            ) : (
              <PublicFormFields
                form={form}
                answers={answers}
                disabled={busy}
                onAnswer={updateAnswer}
                problemOf={problemOf}
                shown={logicPath.shown}
                onlySectionId={paged ? pager.current?.id : undefined}
                startNumber={pager.questionsBefore}
              />
            )}
          </AnswersScope>
          </UploadScope>
        </form>

        {needsCaptcha && form.captcha && (onePerScreen ? (!onDetailsScreen && steps.isLast) || canSaveForLater : !paged || pager.isLast || canSaveForLater) && (
          <CaptchaWidget config={form.captcha} onToken={setCaptchaToken} resetKey={captchaKey} />
        )}

        <div className="flex flex-wrap items-center gap-2 pb-10">
          {onePerScreen && !onDetailsScreen && (!steps.isFirst || needDetails) && (
            <button
              type="button"
              onClick={previousScreen}
              disabled={busy}
              className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground hover:bg-muted/60 disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" />
              {t("previous")}
            </button>
          )}
          {!onePerScreen && paged && pager.canGoBack && (
            <button
              type="button"
              onClick={goBack}
              disabled={busy}
              className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground hover:bg-muted/60 disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" />
              {t("previous")}
            </button>
          )}
          <div className="flex flex-wrap gap-2 ms-auto">
            {canSaveForLater && (
              <button
                type="button"
                onClick={() => void saveForLater()}
                disabled={busy}
                aria-busy={savingDraft}
                className="inline-flex items-center gap-2 pointer-coarse:min-h-11 px-4 py-2 rounded-md border border-border bg-background text-sm font-medium text-foreground transition-colors hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {savingDraft ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" />}
                {savingDraft ? t("savingDraft") : t("saveForLater")}
              </button>
            )}
            {onePerScreen && (onDetailsScreen || !steps.isLast) ? (
              <button
                type="button"
                onClick={nextScreen}
                disabled={busy}
                className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {t("next")}
                <ChevronRight className="h-4 w-4 rtl:-scale-x-100" />
              </button>
            ) : !onePerScreen && paged && !pager.isLast ? (
              <button
                type="button"
                onClick={goNext}
                disabled={busy}
                className="inline-flex items-center gap-1 pointer-coarse:min-h-11 px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {t("next")}
                <ChevronRight className="h-4 w-4 rtl:-scale-x-100" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={busy}
                aria-busy={submitting}
                className="inline-flex items-center gap-2 pointer-coarse:min-h-11 px-5 py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {submitting ? t("submitting") : mode === "edit" ? t("saveChanges") : t("submit")}
              </button>
            )}
          </div>
        </div>
        </>
        )}
      </div>
    </ThemedPage>
    </MediaScope>
  );
}

// Shown once there is nothing left to answer: on the form itself it would
// lead people away halfway.
function HomeLink() {
  const t = useTranslations("publicForm");
  return (
    <Link
      href="/"
      className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 pointer-coarse:min-h-11 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <Home className="h-4 w-4" aria-hidden="true" />
      {t("visitHomepage")}
    </Link>
  );
}

// A link the respondent keeps (to resume a draft or change a response)
function LinkBox({ label, url, onCopy }: { label: string; url: string; onCopy: () => void }) {
  const t = useTranslations("publicForm");
  return (
    <div className="w-full flex flex-col gap-2 text-start">
      <p className="text-sm text-foreground">{label}</p>
      <div className="flex items-center gap-2">
        <input
          readOnly
          value={url}
          dir="ltr"
          aria-label={t("yourLink")}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 px-3 py-2 rounded-md border border-border bg-background text-xs text-foreground font-mono pointer-coarse:text-base"
        />
        <button
          type="button"
          onClick={onCopy}
          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 pointer-coarse:min-h-11 rounded-md border border-border bg-background text-xs font-medium text-foreground hover:bg-muted/60"
        >
          <Copy className="h-3.5 w-3.5" />
          {t("copyLink")}
        </button>
      </div>
    </div>
  );
}

// One question per screen (T2.10.12): the question, with the display blocks
// that come with it.
function OneScreen({
  step,
  number,
  answers,
  disabled,
  onAnswer,
  problemOf,
}: {
  step: { question: PublicFormField | null; before: PublicFormField[]; after: PublicFormField[] };
  number?: number;
  answers: Record<string, unknown>;
  disabled: boolean;
  onAnswer: (id: number, v: unknown) => void;
  problemOf: (field: PublicFormField, value: unknown) => AnswerProblem | null;
}) {
  const card = (field: PublicFormField, num?: number) => (
    <QuestionCard
      key={field.id}
      field={toAnswerField(field)}
      num={num}
      value={answers[String(field.id)]}
      onChange={(v) => onAnswer(field.id, v)}
      disabled={disabled}
      problem={problemOf(field, answers[String(field.id)])}
    />
  );
  return (
    <>
      {step.before.map((f) => card(f))}
      {step.question && card(step.question, number)}
      {step.after.map((f) => card(f))}
    </>
  );
}

function PublicFormFields({
  form,
  answers,
  disabled,
  onAnswer,
  problemOf,
  shown,
  onlySectionId,
  startNumber = 0,
}: {
  form: PublicForm;
  answers: Record<string, unknown>;
  disabled: boolean;
  onAnswer: (id: number, v: unknown) => void;
  /** What's wrong with an answer, once its page has been checked. */
  problemOf: (field: PublicFormField, value: unknown) => AnswerProblem | null;
  /** The questions the form's logic shows; the rest aren't rendered. */
  shown: Set<number>;
  /** Render just this section (paged forms). */
  onlySectionId?: number;
  /** Questions answered on earlier pages of the path, for numbering. */
  startNumber?: number;
}) {
  const dir = useContentDirection();
  const sections = orderedSections(form.sections ?? []);
  const hasSections = sections.length > 0;

  const sortedFields = form.fields.filter((f) => shown.has(f.id)).sort((a, b) => a.order - b.order);

  // a single page continues from the questions already seen on the path;
  // display blocks aren't numbered
  const fieldNumber =
    onlySectionId != null
      ? questionNumbers(sortedFields.filter((f) => f.section_id === onlySectionId), startNumber)
      : questionNumbers(
          hasSections
            ? sections.flatMap((section) => sortedFields.filter((sf) => sf.section_id === section.id))
            : sortedFields
        );

  const renderField = (field: PublicFormField, num: number | undefined) => (
    <QuestionCard
      key={field.id}
      field={toAnswerField(field)}
      num={form.hide_question_numbers ? undefined : num}
      value={answers[String(field.id)]}
      onChange={(v) => onAnswer(field.id, v)}
      disabled={disabled}
      problem={problemOf(field, answers[String(field.id)])}
    />
  );

  if (!hasSections) {
    return <>{sortedFields.map((f) => renderField(f, fieldNumber.get(f.id)))}</>;
  }

  const pages =
    onlySectionId != null
      ? sections.filter((s) => s.id === onlySectionId)
      : sections;

  return (
    <>
      {pages.map((section) => {
        const sFields = sortedFields.filter((f) => f.section_id === section.id);
        return (
          <div key={section.id} className="flex flex-col gap-4">
            <div className="rounded-lg bg-card text-card-foreground border border-border border-s-4 border-s-primary shadow-sm p-5">
              <h2 dir={dir} className="text-base font-semibold text-foreground">
                {section.title}
              </h2>
              {section.description && (
                <p dir={dir} className="text-sm text-muted-foreground mt-1">
                  {section.description}
                </p>
              )}
            </div>
            {sFields.map((f) => renderField(f, fieldNumber.get(f.id)))}
          </div>
        );
      })}
    </>
  );
}

function LabeledInput({
  label,
  value,
  onChange,
  type = "text",
  dir,
  required = false,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  /** Fixed for what reads left to right everywhere; text finds its own. */
  dir?: "ltr";
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {required && <span className="text-destructive ms-0.5">*</span>}
      </span>
      <input
        type={type}
        dir={dir ?? (value.trim() ? "auto" : undefined)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className="px-3 py-2 rounded-md border border-border bg-background text-sm text-foreground outline-none focus:border-primary disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:text-base"
      />
    </label>
  );
}
