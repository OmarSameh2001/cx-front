import { randomInt } from "node:crypto";

import { expect, request, type APIRequestContext, type APIResponse, type Locator, type Page } from "@playwright/test";

import { API_URL, USERS, uniqueName } from "./users";

// E2.9: what the form engine's end-to-end specs share. A form with every
// question type in either language, the answers to it, and the hands that
// fill it in through the real screens.

export type Lang = "en" | "ar";
export const APP = "http://localhost:3000";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The response's JSON, once its status is the one expected. */
export async function ok(res: APIResponse, status = 200): Promise<any> {
  expect(res.status(), `${res.url()} ${(await res.text()).slice(0, 600)}`).toBe(status);
  return status === 204 ? null : res.json();
}

/** Refused with this status and code; returns the body. */
export async function refused(res: APIResponse, status: number, code?: string): Promise<any> {
  const text = await res.text();
  expect(res.status(), `${res.url()} ${text.slice(0, 600)}`).toBe(status);
  const body = JSON.parse(text);
  if (code) expect(body.error).toBe(code);
  return body;
}

/** Someone who isn't signed in, at an address of their own (public links are limited per address). */
export async function visitor(locale: Lang = "en"): Promise<APIRequestContext> {
  const ip = `198.51.${randomInt(0, 256)}.${randomInt(1, 255)}`;
  return request.newContext({
    baseURL: API_URL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { "X-Forwarded-For": ip, "Accept-Language": locale },
  });
}

export async function signedInAs(storage: string, locale: Lang = "en"): Promise<APIRequestContext> {
  return request.newContext({ baseURL: API_URL, storageState: storage, extraHTTPHeaders: { "Accept-Language": locale } });
}

export const emailFor = (who: string) =>
  `e2e-${who}-${Date.now()}-${randomInt(0, 1e6)}@example.com`.toLowerCase();

export interface MadeForm {
  id: number;
  name: string;
  token: string;
  body: any;
  /** field id by question text */
  f: (question: string) => number;
  /** field key by question text */
  key: (question: string) => string;
}

export function made(body: any): MadeForm {
  const find = (question: string) => {
    const field = body.fields.find((x: any) => x.question === question);
    if (!field) throw new Error(`no question "${question}" in form ${body.id}`);
    return field;
  };
  return {
    id: body.id,
    name: body.name,
    token: body.public_token,
    body,
    f: (q) => find(q).id,
    key: (q) => find(q).key,
  };
}

/** Forms a spec makes, put away at the end: those with responses can only be archived. */
export class FormShelf {
  readonly forms: number[] = [];
  constructor(readonly api: APIRequestContext) {}

  async make(data: object): Promise<MadeForm> {
    const body = await ok(
      await this.api.post("/forms", {
        data: { name: uniqueName(), type: "questionnaire", submitter_type: ["customer"], ...data },
      }),
      201
    );
    this.forms.push(body.id);
    return made(body);
  }

  async patch(form: MadeForm, data: object, publish = false): Promise<MadeForm> {
    let body = await ok(await this.api.patch(`/forms/${form.id}`, { data }));
    if (publish && body.has_unpublished_changes) body = await ok(await this.api.post(`/forms/${form.id}/publish`));
    return made(body);
  }

  async clear(): Promise<void> {
    for (const id of this.forms) {
      await this.api.post(`/forms/${id}/deactivate`);
      const gone = await this.api.delete(`/forms/${id}`);
      if (gone.status() !== 204) {
        await this.api.delete(`/forms/${id}/public-token`);
        await this.api.patch(`/forms/${id}`, { data: { is_archived: true } });
      }
    }
  }
}

// ── every question type, in both languages ──────────────────────────────────

export interface Sample {
  type: string;
  question: string;
  options?: string[];
  config?: object;
  help_text?: string;
  /** as the API takes it; display blocks have none */
  answer?: unknown;
  /** what the reviewer reads for it, in this language */
  shown?: string | RegExp;
}

export const SAMPLES: Record<Lang, Sample[]> = {
  en: [
    { type: "heading", question: "Welcome", help_text: "A few words first" },
    { type: "single_choice", question: "How was it?", options: ["Great", "Fine, thanks", "Bad"], answer: "Fine, thanks", shown: "Fine, thanks" },
    { type: "multi_choice", question: "What mattered?", options: ["Price", "Speed, mostly", "Staff"], answer: ["Speed, mostly", "Staff"], shown: "Speed, mostly, Staff" },
    { type: "dropdown", question: "Which branch?", options: ["North", "South"], answer: "South", shown: "South" },
    { type: "boolean", question: "Were you happy?", answer: "true", shown: "Yes" },
    { type: "image_choice", question: "Pick a look", options: ["Light", "Dark"], answer: "Dark", shown: "Dark" },
    { type: "scale", question: "Rate the visit", options: ["Poor", "Great"], config: { min: 1, max: 5, allow_na: true }, answer: 4, shown: "4" },
    { type: "rating", question: "Give stars", config: { levels: 5 }, answer: 3 },
    { type: "nps", question: "Would you recommend us?", answer: 9, shown: /9\s*Promoter/ },
    { type: "slider", question: "How long did you wait?", config: { min: 0, max: 60, step: 5 }, answer: 15, shown: "15" },
    { type: "likert", question: "Do you agree?", config: { rows: ["Staff were kind", "It was clean"], columns: ["No", "Maybe", "Yes"] }, answer: { "Staff were kind": "Yes", "It was clean": "Maybe" }, shown: "Staff were kind" },
    { type: "choice_grid", question: "Judge each", config: { rows: ["Food", "Price"], columns: ["Bad", "Good"] }, answer: { Food: "Good", Price: "Bad" }, shown: "Food" },
    { type: "checkbox_grid", question: "When do you come?", config: { rows: ["Weekday", "Weekend"], columns: ["Morning", "Evening"] }, answer: { Weekday: ["Morning", "Evening"], Weekend: ["Evening"] }, shown: "Morning, Evening" },
    { type: "paragraph", question: "Almost there", help_text: "Only a few more" },
    { type: "text", question: "In a word?", answer: "Lovely", shown: "Lovely" },
    { type: "long_text", question: "Tell us more", config: { max_length: 500 }, answer: "It was good.\nI will be back.", shown: "I will be back." },
    { type: "email", question: "Another address?", answer: "someone@example.com", shown: "someone@example.com" },
    { type: "phone_number", question: "Phone?", answer: "+20 100 123 4567", shown: "+20 100 123 4567" },
    { type: "number", question: "How many came?", config: { min: 1, max: 20, integer_only: true, unit: "people" }, answer: 4, shown: "4 people" },
    { type: "currency", question: "How much did you pay?", config: { currency: "SAR", max: 5000 }, answer: 120.5, shown: "SAR 120.5" },
    { type: "date", question: "Which day?", answer: "2026-11-20", shown: "2026-11-20" },
    { type: "time", question: "What time?", answer: "18:30", shown: "18:30" },
    { type: "video", question: "Our story", config: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } },
  ],
  ar: [
    { type: "heading", question: "أهلًا بك", help_text: "كلمات قليلة أولًا" },
    { type: "single_choice", question: "كيف كانت الزيارة؟", options: ["رائعة", "جيدة، شكرًا", "سيئة"], answer: "جيدة، شكرًا", shown: "جيدة، شكرًا" },
    { type: "multi_choice", question: "ما المهم لديك؟", options: ["السعر", "السرعة", "الموظفون"], answer: ["السرعة", "الموظفون"], shown: "السرعة, الموظفون" },
    { type: "dropdown", question: "أي فرع؟", options: ["الشمال", "الجنوب"], answer: "الجنوب", shown: "الجنوب" },
    { type: "boolean", question: "هل كنت سعيدًا؟", answer: "true", shown: "نعم" },
    { type: "image_choice", question: "اختر شكلًا", options: ["فاتح", "داكن"], answer: "داكن", shown: "داكن" },
    { type: "scale", question: "قيّم الزيارة", options: ["ضعيفة", "ممتازة"], config: { min: 1, max: 5, allow_na: true }, answer: 4, shown: "4" },
    { type: "rating", question: "أعط نجومًا", config: { levels: 5 }, answer: 3 },
    { type: "nps", question: "هل توصي بنا؟", answer: 9, shown: /9\s*مروّج/ },
    { type: "slider", question: "كم انتظرت؟", config: { min: 0, max: 60, step: 5 }, answer: 15, shown: "15" },
    { type: "likert", question: "هل توافق؟", config: { rows: ["الموظفون لطفاء", "المكان نظيف"], columns: ["لا", "ربما", "نعم"] }, answer: { "الموظفون لطفاء": "نعم", "المكان نظيف": "ربما" }, shown: "الموظفون لطفاء" },
    { type: "choice_grid", question: "احكم على كل بند", config: { rows: ["الطعام", "الأسعار"], columns: ["سيئ", "جيد"] }, answer: { "الطعام": "جيد", "الأسعار": "سيئ" }, shown: "الطعام" },
    { type: "checkbox_grid", question: "متى تزورنا؟", config: { rows: ["أيام العمل", "العطلة"], columns: ["صباحًا", "مساءً"] }, answer: { "أيام العمل": ["صباحًا", "مساءً"], "العطلة": ["مساءً"] }, shown: "صباحًا, مساءً" },
    { type: "paragraph", question: "اقتربنا من النهاية", help_text: "بقي القليل" },
    { type: "text", question: "بكلمة واحدة؟", answer: "جميل", shown: "جميل" },
    { type: "long_text", question: "أخبرنا المزيد", config: { max_length: 500 }, answer: "كانت تجربة جيدة.\nسأعود.", shown: "سأعود." },
    { type: "email", question: "بريد آخر؟", answer: "someone@example.com", shown: "someone@example.com" },
    { type: "phone_number", question: "رقم الهاتف؟", answer: "+20 100 123 4567", shown: "+20 100 123 4567" },
    { type: "number", question: "كم شخصًا حضر؟", config: { min: 1, max: 20, integer_only: true, unit: "أشخاص" }, answer: 4, shown: "4 أشخاص" },
    { type: "currency", question: "كم دفعت؟", config: { currency: "SAR", max: 5000 }, answer: 120.5, shown: "SAR 120.5" },
    { type: "date", question: "أي يوم؟", answer: "2026-11-20", shown: "2026-11-20" },
    { type: "time", question: "في أي ساعة؟", answer: "18:30", shown: "18:30" },
    { type: "video", question: "قصتنا", config: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } },
  ],
};

export const isQuestion = (s: Sample) => s.answer !== undefined;

/** The samples as form fields, all required. */
export function sampleFields(lang: Lang, more: object = {}): object[] {
  return SAMPLES[lang].map((s, order) => ({
    question: s.question, type: s.type, options: s.options, config: s.config, help_text: s.help_text, order,
    is_required: isQuestion(s), ...more,
  }));
}

/** The sample answers, by field id. */
export function sampleAnswers(lang: Lang, form: MadeForm): Record<string, unknown> {
  return Object.fromEntries(SAMPLES[lang].filter(isQuestion).map((s) => [String(form.f(s.question)), s.answer]));
}

// ── filling in through the screens ──────────────────────────────────────────

export const WORDS = {
  en: {
    yes: "Yes", no: "No", next: "Next", previous: "Previous", submit: "Submit", email: "Email", phone: "Phone", firstName: "First name", lastName: "Last name",
    required: "Please answer this question.", everyRow: "Please answer every row.",
    notApplicable: "Not applicable",
  },
  ar: {
    yes: "نعم", no: "لا", next: "التالي", previous: "السابق", submit: "إرسال", email: "البريد الإلكتروني", phone: "الهاتف", firstName: "الاسم الأول", lastName: "اسم العائلة",
    required: "يرجى الإجابة على هذا السؤال.", everyRow: "يرجى الإجابة على كل صف.",
    notApplicable: "لا ينطبق",
  },
} as const;

/** A question's card. */
export const card = (page: Page, fieldId: number): Locator => page.locator(`#question-${fieldId}`);

/** Answers one question the way a person would. */
export async function answerOn(page: Page, lang: Lang, type: string, fieldId: number, answer: any): Promise<void> {
  const box = card(page, fieldId);
  const radio = (name: string | RegExp) => box.getByRole("radio", { name, exact: true });
  switch (type) {
    case "single_choice":
      return radio(answer).check();
    case "boolean":
      return radio(String(answer) === "true" ? WORDS[lang].yes : WORDS[lang].no).check();
    case "multi_choice":
      for (const option of answer) await box.getByRole("checkbox", { name: option, exact: true }).check();
      return;
    case "dropdown":
      await box.getByRole("combobox").selectOption({ label: answer });
      return;
    case "image_choice":
      await box.locator("label").filter({ hasText: answer }).click();
      return;
    case "scale":
    case "nps":
      return radio(answer === "na" ? WORDS[lang].notApplicable : String(answer)).check({ force: true });
    case "rating":
      // named in words in Arabic ("two stars"), so picked by value
      return box.locator(`input[type="radio"][value="${answer}"]`).check({ force: true });
    case "slider":
      return box.getByRole("slider").fill(String(answer));
    case "likert":
    case "choice_grid":
      for (const [row, column] of Object.entries(answer)) await radio(`${row}: ${column}`).check();
      return;
    case "checkbox_grid":
      for (const [row, columns] of Object.entries(answer as Record<string, string[]>))
        for (const column of columns) await box.getByRole("checkbox", { name: `${row}: ${column}`, exact: true }).check();
      return;
    default:
      return box.locator("input, textarea").first().fill(String(answer));
  }
}

/** A customer's details on the first page. */
export async function fillDetails(
  page: Page, lang: Lang, who: { email: string; first: string; last: string; phone?: string }
): Promise<void> {
  const w = WORDS[lang];
  // the label's star is part of its text
  const details = page.locator("section").filter({ has: page.locator("h2") }).first();
  await details.getByLabel(w.email).fill(who.email);
  await details.getByLabel(w.firstName).fill(who.first);
  await details.getByLabel(w.lastName).fill(who.last);
  if (who.phone) await details.getByLabel(w.phone).fill(who.phone);
}

/** Presses the page's submit and returns what the API answered. */
export async function submitPublic(page: Page, lang: Lang): Promise<any> {
  const sent = page.waitForResponse((r) => /\/public\/forms\/[^/]+\/submit$/.test(r.url()) && r.request().method() === "POST");
  await page.getByRole("button", { name: WORDS[lang].submit, exact: true }).click();
  const res = await sent;
  expect(res.status(), await res.text()).toBe(201);
  return res.json();
}

/** The page in a language, as the language switch sets it. */
export async function speak(page: Page, lang: Lang): Promise<void> {
  await page.context().addCookies([{ name: "NEXT_LOCALE", value: lang, url: APP }]);
}

/** Nothing on the page pushes it sideways. */
export async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const over = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= width + 1) return null;
    // the widest offender, to say where to look
    let worst = "";
    let most = 0;
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      const r = el.getBoundingClientRect();
      const past = Math.max(r.right - width, -r.left);
      if (past > most && getComputedStyle(el).position !== "fixed") {
        most = past;
        worst = `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)} (${Math.round(past)}px)`;
      }
    }
    if (!worst) {
      // text running out of its box, which no box shows
      const spilling = Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter(
        (el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "visible"
      );
      const el = spilling[spilling.length - 1];
      if (el) worst = `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)} "${el.innerText.slice(0, 40)}"`;
    }
    return `${document.documentElement.scrollWidth} > ${width}: ${worst}`;
  });
  expect(over, where).toBeNull();
}

/** Collects what the browser complains about, for a page that should be quiet. */
export function complaints(page: Page): string[] {
  const list: string[] = [];
  page.on("pageerror", (e) => list.push(`page error: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    // refused requests are the API's business; the tests check those themselves
    if (/Failed to load resource/.test(text)) return;
    list.push(`console: ${text.slice(0, 300)}`);
  });
  return list;
}

export const ADMIN = USERS.orgAdmin.storage;
export const AGENT = USERS.agent.storage;
