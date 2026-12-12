// A stand-in for an OpenAI-compatible chat API, for e2e/gaps-ai-generate-curl.sh.
// The API under test is pointed at it with a provider named "mock"
// (MOCK_KIND=openai_compatible, MOCK_STRUCTURED_METHOD=json_mode), so no real
// AI provider is called and nothing leaves the machine.
//
// POST /v1/chat/completions  answers a form-generation request with a draft
//                            in the GeneratedForm shape. Words in the
//                            description steer it:
//                              [bad-once]   the first reply breaks the schema,
//                                           the next is good (the API retries)
//                              [always-bad] every reply breaks the schema
//                              [down]       answers 500, like a provider outage
//                            "Write the form in Arabic" gives an Arabic draft.
// GET  /__last               the last request body
// GET  /__calls              how many completions were asked for
// GET  /health
//   Usage: MOCK_AI_PORT=9412 node e2e/mock-ai-form.mjs
import http from "node:http";

const PORT = Number(process.env.MOCK_AI_PORT ?? 9412);
let last = null;
let calls = 0;
const seen = new Map(); // description -> replies given

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function textOf(content) {
  if (typeof content === "string") return content;
  return (content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
}

function draft(arabic) {
  const t = arabic
    ? { name: "استبيان التوصيل", s1: "الطلب", s2: "المتابعة", late: "هل وصل طلبك متأخرًا؟", rate: "قيّم السائق", why: "ما الذي حدث؟" }
    : { name: "Delivery survey", s1: "Your order", s2: "Follow-up", late: "Was your order late?", rate: "Rate the driver", why: "What happened?" };
  return {
    name: t.name,
    description: "Drafted by the stand-in AI",
    type: "questionnaire",
    submitter_type: ["customer"],
    fields: [],
    sections: [
      {
        title: t.s1,
        fields: [
          { question: t.late, type: "boolean", is_required: true, branching: [{ answer: "false", go_to: "end" }] },
          { question: t.rate, type: "rating" },
        ],
      },
      {
        title: t.s2,
        fields: [{ question: t.why, type: "long_text", is_required: true }],
      },
    ],
  };
}

// asked for an exam: a marked question, and a branch the API must drop (exams don't branch)
function examDraft() {
  return {
    name: "Safety quiz",
    type: "exam",
    submitter_type: ["employee"],
    fields: [
      {
        question: "Which exit is closest?",
        type: "single_choice",
        options: ["North", "South"],
        right_answer: "North",
        score_weight: 1,
        is_required: true,
        branching: [{ answer: "South", go_to: "end" }],
      },
    ],
    sections: [],
  };
}

// a section without questions: GeneratedSection needs at least one
const broken = { name: "Broken", type: "questionnaire", submitter_type: ["customer"], sections: [{ title: "Empty", fields: [] }] };

function reply(res, body, content) {
  return send(res, 200, {
    id: "chatcmpl-mock-form",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: body.model ?? "mock",
    choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(content) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
      if (req.method === "GET" && req.url === "/__last") return send(res, 200, last ?? {});
      if (req.method === "GET" && req.url === "/__calls") return send(res, 200, { calls });
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        let body;
        try {
          body = JSON.parse(raw);
        } catch (e) {
          return send(res, 400, { error: { message: String(e) } });
        }
        last = body;
        calls += 1;
        // the first user message holds the description; later ones are "fix it" turns
        const text = textOf((body.messages ?? []).find((m) => m.role === "user")?.content);
        if (text.includes("[down]")) return send(res, 500, { error: { message: "stand-in outage" } });
        const n = (seen.get(text) ?? 0) + 1;
        seen.set(text, n);
        if (text.includes("[always-bad]") || (text.includes("[bad-once]") && n === 1)) return reply(res, body, broken);
        if (/form type must be "exam"/.test(text)) return reply(res, body, examDraft());
        return reply(res, body, draft(/Write the form in Arabic/i.test(text)));
      }
      send(res, 404, { error: { message: "not found" } });
    });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`mock AI (forms) on ${PORT}`));
