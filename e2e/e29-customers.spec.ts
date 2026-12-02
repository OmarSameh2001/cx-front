import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

import {
  ADMIN, FormShelf, WORDS, answerOn, card, emailFor, fillDetails, made, ok, refused, signedInAs, speak, submitPublic, visitor,
  type Lang, type MadeForm,
} from "./forms-e29";

// E2.9: customers and public links, through the real page and API. When a
// form takes responses, who may answer and how often, saved drafts and edit
// links, branch links and personal links, files, lost connections, forms that
// change while they're open, and text that tries to be code.

test.setTimeout(120_000);
test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

let admin: APIRequestContext;
let shelf: FormShelf;
let me: { organisation_id: number; unit_id: number; id: number };

test.beforeAll(async () => {
  admin = await signedInAs(ADMIN);
  shelf = new FormShelf(admin);
  me = (await ok(await admin.get("/auth/session"))).user;
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  await shelf?.clear();
  await admin?.dispose();
});

const day = 24 * 3600 * 1000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const QUESTION = { en: "How was it?", ar: "كيف كانت؟" };
const choice = (lang: Lang = "en", more: object = {}) => ({
  question: QUESTION[lang], type: "single_choice", options: lang === "en" ? ["Good", "Bad"] : ["جيدة", "سيئة"], is_required: true, order: 0, ...more,
});
const person = (who = "guest") => ({ email: emailFor(who), first_name: "Mona", last_name: "Guest" });
const submit = (api: APIRequestContext, form: MadeForm, data: object) => api.post(`/public/forms/${form.token}/submit`, { data });
const open = (page: Page, form: MadeForm, query = "") => page.goto(`/public/form/${form.token}${query}`);
const another = (browser: Browser) => browser.newContext({ storageState: { cookies: [], origins: [] } });

test.describe("when a form takes responses", () => {
  for (const lang of ["en", "ar"] as const) {
    test(`before, after and off, in ${lang}`, async ({ page }) => {
      await speak(page, lang);
      const form = await shelf.make({ settings: { opens_at: iso(2 * day), language: lang }, fields: [choice(lang)] });
      await open(page, form);
      await expect(page.getByText(lang === "ar" ? /^يفتح هذا النموذج في/ : /^This form opens on/)).toBeVisible();
      await expect(page.getByRole("button", { name: WORDS[lang].submit })).toHaveCount(0);
      const anyone = await visitor(lang);
      const early = await refused(await submit(anyone, form, { customer: person(), answers: {} }), 409, "public_forms.not_open_yet");
      // a date a person can read
      expect(early.detail).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
      if (lang === "ar") expect(early.detail.replace("UTC", "")).not.toMatch(/[A-Za-z]{2,}/);

      await shelf.patch(form, { settings: { opens_at: null, closes_at: iso(-day) } });
      await page.reload();
      await expect(page.getByText(lang === "ar" ? /^توقف هذا النموذج/ : /^This form stopped taking responses/)).toBeVisible();

      const words = lang === "ar" ? "انتهى الاستبيان. شكرًا لكم." : "This survey has ended. Thank you.";
      await shelf.patch(form, { settings: { closed_message: words } });
      await page.reload();
      await expect(page.getByText(words)).toBeVisible();
      expect((await refused(await submit(anyone, form, { customer: person(), answers: { [form.f(QUESTION[lang])]: "x" } }), 409)).detail).toContain(words);

      // switched off, then its link revoked: nothing about the form is given away
      await shelf.patch(form, { settings: { closes_at: null, closed_message: null } });
      await ok(await admin.post(`/forms/${form.id}/deactivate`));
      await page.reload();
      await expect(page.getByRole("heading", { name: lang === "ar" ? "هذا النموذج غير متاح" : "This form isn't available" })).toBeVisible();
      await expect(page.getByText(form.name)).toHaveCount(0);
      await ok(await admin.post(`/forms/${form.id}/activate`));
      await page.reload();
      await expect(page.getByRole("heading", { name: form.name })).toBeVisible();
      await ok(await admin.delete(`/forms/${form.id}/public-token`));
      await page.reload();
      await expect(page.getByText(form.name)).toHaveCount(0);
      await anyone.dispose();
    });
  }

  test("a replaced link ends the old one", async ({ page }) => {
    const form = await shelf.make({ fields: [choice()] });
    const replaced = made(await ok(await admin.post(`/forms/${form.id}/public-token`)));
    expect(replaced.token).not.toBe(form.token);
    await open(page, form);
    await expect(page.getByRole("heading", { name: "This form isn't available" })).toBeVisible();
    await open(page, replaced);
    await expect(page.getByRole("heading", { name: form.name })).toBeVisible();
  });
});

test.describe("who answers, and how often", () => {
  test("one response per person, whatever the case of their email, even sent five times at once", async ({ page }) => {
    const form = await shelf.make({ settings: { one_response_per_person: true }, fields: [choice()] });
    const anyone = await visitor();
    const who = person("once");
    const answers = { [form.f(QUESTION.en)]: "Good" };
    const all = await Promise.all(Array.from({ length: 5 }, () => submit(anyone, form, { customer: who, answers })));
    expect(all.map((r) => r.status()).sort()).toEqual([201, 409, 409, 409, 409]);
    await refused(await submit(anyone, form, { customer: { ...who, email: who.email.toUpperCase() }, answers }), 409, "public_forms.already_responded");
    expect((await ok(await admin.get(`/submissions?form_id=${form.id}`))).total).toBe(1);

    // said in their language on the page
    await speak(page, "ar");
    await open(page, form);
    await fillDetails(page, "ar", { email: who.email, first: "منى", last: "ضيف" });
    await answerOn(page, "ar", "single_choice", form.f(QUESTION.en), "Good");
    await page.getByRole("button", { name: WORDS.ar.submit, exact: true }).click();
    await expect(page.getByText("لقد أجبت على هذا النموذج من قبل")).toBeVisible();
    await anyone.dispose();
  });

  test("a limit of attempts holds, and a stranger's details never change a customer's record", async () => {
    const form = await shelf.make({ settings: { max_attempts: 2 }, fields: [choice()] });
    const anyone = await visitor();
    const who = person("twice");
    const answers = { [form.f(QUESTION.en)]: "Good" };
    const first = await ok(await submit(anyone, form, { customer: who, answers }), 201);
    const second = await ok(await submit(anyone, form, { customer: { ...who, first_name: "Other", last_name: "Name" }, answers }), 201);
    await refused(await submit(anyone, form, { customer: who, answers }), 409, "public_forms.max_attempts");
    // nothing in the answer says whether the email was known
    expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
    const a = await ok(await admin.get(`/submissions/${first.submission_id}/detail`));
    const b = await ok(await admin.get(`/submissions/${second.submission_id}/detail`));
    expect(b.customer_id).toBe(a.customer_id);
    expect(b.contact).toMatchObject({ first_name: "Other", last_name: "Name" });
    expect(await ok(await admin.get(`/customers/${a.customer_id}`))).toMatchObject({ first_name: "Mona", last_name: "Guest" });
    await anyone.dispose();
  });

  test("an anonymous form asks for no details and keeps none", async ({ page, browser }) => {
    const form = await shelf.make({ settings: { anonymous: true, one_response_per_person: true }, fields: [choice()] });
    await open(page, form);
    await expect(page.getByText(/This form is anonymous/)).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Bad");
    const sent = await submitPublic(page, "en");
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail).toMatchObject({ anonymous: true, customer_id: null, user_id: null, contact: null, submitter_name: null });
    expect(JSON.stringify(detail)).not.toContain("respondent_key");

    // the same browser is held to one response; another one isn't
    await page.evaluate(() => sessionStorage.clear());
    await open(page, form);
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Good");
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByText("You have already answered this form")).toBeVisible();
    const context = await another(browser);
    const other = await context.newPage();
    await open(other, form);
    await answerOn(other, "en", "single_choice", form.f(QUESTION.en), "Good");
    await submitPublic(other, "en");
    await context.close();

    // the results, the list and the export name nobody
    const csv = await (await admin.post("/results/export", { data: { form_id: form.id, format: "csv" } })).text();
    expect(csv.split("\n").filter((l) => l.includes("Anonymous"))).toHaveLength(2);
    expect(csv).not.toContain("@");
  });
});

test.describe("finishing later and changing a response", () => {
  test("a saved draft is carried on from its link, about the same branch", async ({ page, browser }) => {
    const form = await shelf.make({
      settings: { allow_resume: true, hidden_fields: [{ key: "branch" }], subject: { employee: "off", unit: "required" } },
      fields: [choice(), { question: "Tell us more", type: "long_text", is_required: true, order: 1 }],
    });
    const link = await ok(
      await admin.post(`/forms/${form.id}/prefill-links`, { data: { hidden: { branch: "north" }, subject_unit_id: me.unit_id } }),
      201
    );
    const unit = (await ok(await admin.get(`/units/${me.unit_id}?organisation_id=${me.organisation_id}`))).name;

    // without the branch's link nothing can be sent, and the page says why
    await open(page, form);
    await expect(page.getByRole("alert").filter({ hasText: "needs a link that says which branch" })).toBeVisible();

    await page.evaluate(() => sessionStorage.clear());
    await open(page, form, `?prefill=${encodeURIComponent(link.token)}`);
    await expect(page.getByText(`About: ${unit}`)).toBeVisible();
    const who = person("draft");
    await fillDetails(page, "en", { email: who.email, first: who.first_name, last: who.last_name });
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Bad");
    await page.getByRole("button", { name: "Save and finish later" }).click();
    const resume = await page.getByLabel("Your link").inputValue();

    // another device: the answers, the details and the branch are there
    const context = await another(browser);
    const phone = await context.newPage();
    await phone.goto(resume);
    await expect(phone.getByText(`About: ${unit}`)).toBeVisible();
    await expect(phone.getByLabel("Email")).toHaveValue(who.email);
    await expect(card(phone, form.f(QUESTION.en)).getByRole("radio", { name: "Bad" })).toBeChecked();
    await answerOn(phone, "en", "long_text", form.f("Tell us more"), "Finished on my phone");
    const sent = await submitPublic(phone, "en");
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail).toMatchObject({
      hidden_fields: { branch: "north" }, subject_unit_id: me.unit_id, subject_unit_name: unit, status: "submitted",
    });
    expect(detail.contact.email).toBe(who.email);

    // the link is spent
    await phone.goto(resume);
    await expect(phone.getByText("This draft was already submitted")).toBeVisible();
    await context.close();
  });

  test("a draft sent three times at once is one response, and half-typed answers can be saved", async () => {
    const form = await shelf.make({
      settings: { allow_resume: true },
      fields: [choice(), { question: "How many?", type: "number", config: { min: 10, max: 20 }, order: 1 }, { question: "Mail?", type: "email", order: 2 }],
    });
    const anyone = await visitor();
    const answers = { [form.f(QUESTION.en)]: "Good", [form.f("How many?")]: 1, [form.f("Mail?")]: "half@" };
    const draft = await ok(await anyone.post(`/public/forms/${form.token}/drafts`, { data: { answers } }), 201);
    const body = { customer: person("race"), resume_token: draft.resume_token };
    await refused(await submit(anyone, form, { ...body, answers }), 422, "submissions.answer_invalid");
    const fixed = { ...answers, [form.f("How many?")]: 12, [form.f("Mail?")]: "whole@example.com" };
    const all = await Promise.all(Array.from({ length: 3 }, () => submit(anyone, form, { ...body, answers: fixed })));
    expect(all.map((r) => r.status()).sort()).toEqual([201, 409, 409]);
    expect((await ok(await admin.get(`/submissions?form_id=${form.id}`))).total).toBe(1);
    const results = await ok(await admin.post("/results/overview", { data: { form_id: form.id } }));
    expect(results.responses).toBe(1);

    // a draft can't be carried on once the form has closed
    const late = await ok(await anyone.post(`/public/forms/${form.token}/drafts`, { data: { answers: {} } }), 201);
    await shelf.patch(form, { settings: { closes_at: iso(-day), closed_message: "All done here." } });
    expect((await refused(await anyone.get(`/public/forms/${form.token}/drafts/${late.resume_token}`), 409)).detail).toContain("All done here.");
    await anyone.dispose();
  });

  test("a sent response is changed with its link, until its time is over", async ({ page }) => {
    const form = await shelf.make({ settings: { edit_window_minutes: 60 }, scoring: { enabled: true }, fields: [choice("en", { right_answer: "Good", score_weight: 1 })] });
    await open(page, form);
    const who = person("edit");
    await fillDetails(page, "en", { email: who.email, first: who.first_name, last: who.last_name });
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Bad");
    const sent = await submitPublic(page, "en");
    const link = await page.getByLabel("Your link").inputValue();
    await page.goto(link);
    await expect(page.getByText("You're changing a response you already sent.")).toBeVisible();
    await expect(card(page, form.f(QUESTION.en)).getByRole("radio", { name: "Bad" })).toBeChecked();
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Good");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: "Changes saved" })).toBeVisible();
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail.score).toBe(100);
    expect(detail.edited_at).toBeTruthy();
    const row = await ok(await admin.post("/results/query", { data: { form_id: form.id, group_by: ["value"], measures: ["count"] } }));
    expect(row.rows).toEqual([{ value: "Good", count: 1 }]);

    await shelf.patch(form, { settings: { edit_window_minutes: null } });
    await page.goto(link);
    await expect(page.getByText("This response can't be changed")).toBeVisible();
  });
});

test.describe("links that carry things", () => {
  test("a branch link's values can't be touched, its answers can", async ({ page }) => {
    const form = await shelf.make({
      settings: { hidden_fields: [{ key: "channel", label: "Channel" }] },
      fields: [
        choice(),
        { question: "Only for the shop", type: "text", order: 1, visible_if: { "==": [{ var: "hidden.channel" }, "shop"] } },
      ],
    });
    const link = await ok(
      await admin.post(`/forms/${form.id}/prefill-links`, { data: { hidden: { channel: "shop" }, answers: { [form.f(QUESTION.en)]: "Bad" } } }),
      201
    );
    await open(page, form);
    await expect(page.getByText("Only for the shop")).toHaveCount(0);
    await page.evaluate(() => sessionStorage.clear());
    await open(page, form, `?prefill=${encodeURIComponent(link.token)}`);
    await expect(page.getByText("Only for the shop")).toBeVisible();
    await expect(card(page, form.f(QUESTION.en)).getByRole("radio", { name: "Bad" })).toBeChecked();
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Good");
    const who = person("prefill");
    await fillDetails(page, "en", { email: who.email, first: who.first_name, last: who.last_name });
    const sent = await submitPublic(page, "en");
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail.hidden_fields).toEqual({ channel: "shop" });
    expect(detail.answers[form.f(QUESTION.en)]).toBe("Good");

    // one character changed, or another form's link, is refused and explained
    const forged = link.token.slice(0, -2) + (link.token.endsWith("A") ? "BB" : "AA");
    await open(page, form, `?prefill=${encodeURIComponent(forged)}`);
    await expect(page.getByText("This link is invalid or has expired")).toBeVisible();
    const other = await shelf.make({ fields: [choice()] });
    const anyone = await visitor();
    await refused(await submit(anyone, other, { customer: person(), answers: { [other.f(QUESTION.en)]: "Good" }, prefill: link.token }), 422, "public_forms.prefill_invalid");
    // hidden values sent without a link are ignored
    const plain = await ok(
      await submit(anyone, form, { customer: person(), answers: { [form.f(QUESTION.en)]: "Good", [form.f("Only for the shop")]: "sneaky" }, hidden: { channel: "shop" } }),
      201
    );
    const kept = await ok(await admin.get(`/submissions/${plain.submission_id}/detail`));
    expect(kept.hidden_fields).toBeNull();
    expect(Object.keys(kept.answers)).toEqual([String(form.f(QUESTION.en))]);
    await anyone.dispose();
  });

  test("a personal link greets its customer, is spent when answered, and ends with its assignment", async ({ page }) => {
    const form = await shelf.make({ settings: { one_response_per_person: true }, fields: [choice()] });
    const customer = await ok(await admin.post("/customers", { data: { email: emailFor("invite"), first_name: "Salma", last_name: "Invited" } }), 201);
    const assigned = await ok(await admin.post(`/forms/${form.id}/customer-assignments`, { data: { customer_ids: [customer.id] } }), 201);
    const token = assigned.items[0].invite_token;
    const query = `?invite=${encodeURIComponent(token)}`;
    await open(page, form, query);
    await expect(page.getByText(/^Hi Salma, this form was sent to you/)).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Good");
    const sent = await submitPublic(page, "en");
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail).toMatchObject({ customer_id: customer.id, contact: { email: customer.email, first_name: "Salma" } });
    const list = await ok(await admin.get(`/forms/${form.id}/customer-assignments`));
    expect(list.items[0]).toMatchObject({ status: "answered" });

    // opened again: thanked, not asked to fill in a form that will refuse them
    await open(page, form, query);
    await expect(page.getByRole("heading", { name: "You've answered this form" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit" })).toHaveCount(0);
    await speak(page, "ar");
    await open(page, form, query);
    await expect(page.getByRole("heading", { name: "لقد أجبت عن هذا النموذج" })).toBeVisible();

    // on another form it means nothing, and without its assignment it's over
    const other = await shelf.make({ fields: [choice()] });
    const anyone = await visitor();
    await refused(await anyone.get(`/public/forms/${other.token}${query}`), 422, "public_forms.invite_invalid");
    await ok(await admin.delete(`/forms/${form.id}/customer-assignments/${assigned.items[0].id}`), 204);
    await refused(await anyone.get(`/public/forms/${form.token}${query}`), 422, "public_forms.invite_invalid");
    await anyone.dispose();
  });

  test("an ending sends people on only to a real web address", async ({ page }) => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//evil.example", "ftp://x.example"]) {
      const res = await admin.post("/forms", {
        data: { name: "E2E bad redirect", type: "questionnaire", submitter_type: ["customer"], fields: [choice()], settings: { endings: [{ id: 1, title: "Bye", redirect_url: bad }] } },
      });
      expect(res.status(), bad).toBe(422);
    }
    const form = await shelf.make({ settings: { endings: [{ id: 1, title: "Off you go", redirect_url: "https://example.com/next" }] }, fields: [choice()] });
    await open(page, form);
    const who = person("redirect");
    await fillDetails(page, "en", { email: who.email, first: who.first_name, last: who.last_name });
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Good");
    await submitPublic(page, "en");
    await expect(page.getByRole("heading", { name: "Off you go" })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Continue/ })).toHaveAttribute("href", "https://example.com/next");
  });
});

test.describe("what the page does when things go wrong", () => {
  test("shuffled questions keep their order through a reload, and the response remembers it", async ({ page }) => {
    const form = await shelf.make({
      settings: { shuffle_questions: true, shuffle_options: true },
      fields: Array.from({ length: 8 }, (_, i) => ({ question: `Q ${i}`, type: "single_choice", options: ["a", "b", "c", "d", "e"], order: i })),
    });
    await open(page, form);
    const order = () => page.locator('[id^="question-"][id$="-label"]').allInnerTexts();
    const options = () => page.locator('[id^="question-"] label').allInnerTexts();
    await expect(page.locator('[id^="question-"][id$="-label"]')).toHaveCount(8);
    const [q, o] = [await order(), await options()];
    await page.getByLabel("First name").fill("Sh"); // progress is kept once something is typed
    await page.reload();
    await expect(page.locator('[id^="question-"][id$="-label"]')).toHaveCount(8);
    expect(await order()).toEqual(q);
    expect(await options()).toEqual(o);
    expect(q.map((t) => t.replace(/^\d+\. /, "")).sort()).toEqual(Array.from({ length: 8 }, (_, i) => `Q ${i}`));
  });

  test("no connection is said in the page's language, and nothing typed is lost", async ({ page, context }) => {
    for (const lang of ["en", "ar"] as const) {
      const form = await shelf.make({ settings: { language: lang }, fields: [choice(lang)] });
      await open(page, form);
      const who = person("offline");
      await fillDetails(page, lang, { email: who.email, first: who.first_name, last: who.last_name });
      const option = lang === "en" ? "Good" : "جيدة";
      await answerOn(page, lang, "single_choice", form.f(QUESTION[lang]), option);
      await context.setOffline(true);
      await page.getByRole("button", { name: WORDS[lang].submit, exact: true }).click();
      await expect(
        page.getByText(lang === "en" ? "Can't reach the server. Check your connection and try again." : "تعذّر الوصول إلى الخادم. تحقق من اتصالك وحاول مرة أخرى.")
      ).toBeVisible();
      await context.setOffline(false);
      await expect(card(page, form.f(QUESTION[lang])).getByRole("radio", { name: option })).toBeChecked();
      await submitPublic(page, lang);
    }
  });

  test("a form changed while it was open shows what's new instead of refusing in vain", async ({ page }) => {
    const form = await shelf.make({ fields: [choice()] });
    await open(page, form);
    const who = person("stale");
    await fillDetails(page, "en", { email: who.email, first: who.first_name, last: who.last_name });
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Good");
    // meanwhile a required question is added and published
    const first = form.body.fields[0];
    const changed = await shelf.patch(
      form,
      { fields: [{ id: first.id, question: first.question, type: first.type, options: first.options, is_required: true, order: 0 }, { question: "Added later", type: "text", is_required: true, order: 1 }] },
      true
    );
    expect(changed.body.current_version.number).toBe(2);
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByText("This form was just updated. Please check the new questions.")).toBeVisible();
    await expect(page.getByText("2. Added later")).toBeVisible();
    await expect(card(page, first.id).getByRole("radio", { name: "Good" })).toBeChecked();
    await answerOn(page, "en", "text", changed.f("Added later"), "Seen");
    const sent = await submitPublic(page, "en");
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    expect(detail.answers).toEqual({ [first.id]: "Good", [changed.f("Added later")]: "Seen" });
  });

  test("a double click sends one response", async ({ page }) => {
    const form = await shelf.make({ fields: [choice()] });
    await open(page, form);
    const who = person("double");
    await fillDetails(page, "en", { email: who.email, first: who.first_name, last: who.last_name });
    await answerOn(page, "en", "single_choice", form.f(QUESTION.en), "Good");
    await page.getByRole("button", { name: "Submit", exact: true }).dblclick();
    await expect(page.getByRole("heading", { name: "Submitted" })).toBeVisible();
    expect((await ok(await admin.get(`/submissions?form_id=${form.id}`))).total).toBe(1);
  });

  test("text that tries to be code stays text, everywhere it's shown", async ({ page, browser }) => {
    const evil = `<img src=x onerror="window.__hit=1"><script>window.__hit=1</script>`;
    const form = await shelf.make({
      name: `E2E ${evil}`,
      description: evil,
      settings: { endings: [{ id: 1, title: evil, message: evil }], subject: { employee: "optional", unit: "off" } },
      sections: [{ id: 1, title: evil, description: evil, order: 0 }],
      fields: [
        { question: evil, type: "single_choice", options: [evil, "ok"], help_text: evil, section_id: 1, order: 0, tags: ["safe"] },
        { question: "Words", type: "long_text", section_id: 1, order: 1 },
      ],
    });
    let hit = false;
    page.on("dialog", (d) => {
      hit = true;
      void d.dismiss();
    });
    await open(page, form);
    const who = emailFor("xss");
    await fillDetails(page, "en", { email: who, first: evil, last: "X" });
    await card(page, form.f(evil)).getByRole("radio").first().check();
    await answerOn(page, "en", "long_text", form.f("Words"), `${evil} {{7*7}} \${7*7} '; DROP TABLE forms;--`);
    const sent = await submitPublic(page, "en");
    await expect(page.getByRole("heading", { name: evil })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __hit?: number }).__hit)).toBeUndefined();

    const staff = await browser.newContext({ storageState: ADMIN });
    const desk = await staff.newPage();
    for (const path of [`/submissions/${sent.submission_id}`, `/form/${form.id}/submissions`, `/form/${form.id}/results`, `/form/${form.id}`, "/form", "/customers"]) {
      await desk.goto(path);
      await desk.waitForLoadState("networkidle");
      expect(await desk.evaluate(() => (window as unknown as { __hit?: number }).__hit), path).toBeUndefined();
    }
    await staff.close();
    expect(hit).toBe(false);
  });

  test("a customer uploads a file, and only the form's reviewers open it", async ({ page }) => {
    const form = await shelf.make({ fields: [{ question: "Your receipt", type: "file", is_required: true, order: 0 }] });
    await open(page, form);
    const who = person("file");
    await fillDetails(page, "en", { email: who.email, first: who.first_name, last: who.last_name });
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(card(page, form.f("Your receipt")).getByRole("alert")).toHaveText("Please answer this question.");
    // an .exe isn't taken, whatever it claims to be
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
    const uploaded = page.waitForResponse((r) => /\/uploads\/\d+\/complete$/.test(r.url()));
    await card(page, form.f("Your receipt")).locator('input[type="file"]').setInputFiles({ name: "receipt.pdf", mimeType: "application/pdf", buffer: pdf });
    expect((await uploaded).status()).toBe(200);
    await expect(card(page, form.f("Your receipt")).getByText("receipt.pdf")).toBeVisible();
    const sent = await submitPublic(page, "en");
    const detail = await ok(await admin.get(`/submissions/${sent.submission_id}/detail`));
    const answer = detail.answers[form.f("Your receipt")];
    expect(answer).toMatchObject({ name: "receipt.pdf", content_type: "application/pdf" });
    expect(answer.token).toBeUndefined();
    const link = await ok(await admin.get(`/files/${answer.file_id}/link`));
    expect(link.url).toMatch(/^https?:\/\//);
    const anyone = await visitor();
    expect([401, 403]).toContain((await anyone.get(`/files/${answer.file_id}/link`)).status());
    // another respondent can't claim it
    await refused(
      await submit(anyone, form, { customer: person("thief"), answers: { [form.f("Your receipt")]: { file_id: answer.file_id } } }), 422
    );
    await anyone.dispose();
  });
});
