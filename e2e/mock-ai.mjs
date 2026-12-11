// A stand-in for an OpenAI-compatible chat API, for e2e/e210-grading-curl.sh.
// The API under test is pointed at it with a provider named "mock"
// (MOCK_KIND=openai_compatible, MOCK_STRUCTURED_METHOD=json_mode), so no real
// AI provider is called and nothing leaves the machine.
//
// POST /v1/chat/completions  answers a grading-suggestions request: half
//                            the marks for each question, with a reason that
//                            says what it was sent (answer length, uploads
//                            read by type) and in which language
// GET  /__last               the last request body, for the script to check
// GET  /health
//   Usage: MOCK_AI_PORT=9411 node e2e/mock-ai.mjs
import http from "node:http";

const PORT = Number(process.env.MOCK_AI_PORT ?? 9411);
let last = null;

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function textOf(content) {
  if (typeof content === "string") return content;
  return (content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
}

// what follows each "Question N, upload K: name" line: the block's type
function uploadsSeen(content) {
  const seen = {};
  if (!Array.isArray(content)) return seen;
  let question = null;
  for (const block of content) {
    const named = block.type === "text" && /^Question (\d+), upload \d+:/.exec(block.text);
    if (named) {
      question = named[1];
      continue;
    }
    if (question && block.type !== "text") {
      const kind =
        block.type === "image_url"
          ? /^data:([^;]+);base64,/.exec(block.image_url?.url ?? "")?.[1] ?? "image?"
          : block.type === "file"
            ? /^data:([^;]+);base64,/.exec(block.file?.file_data ?? "")?.[1] ?? "file?"
            : block.type;
      (seen[question] ??= []).push(kind);
      question = null;
    }
  }
  return seen;
}

function marks(body) {
  const user = (body.messages ?? []).find((m) => m.role === "user");
  const text = textOf(user?.content);
  const json = text.slice(text.indexOf("["), text.lastIndexOf("]") + 1);
  const questions = JSON.parse(json);
  const language = /Write the reasons in (\w+)/.exec(text)?.[1] ?? "?";
  const seen = uploadsSeen(user?.content);
  return questions.map((q) => {
    const read = seen[String(q.id)] ?? [];
    const texts = (q.uploads ?? []).filter((u) => u.text != null).length;
    const judged = q.answer != null || read.length > 0 || texts > 0;
    return {
      question_id: q.id,
      points: judged ? q.max_points / 2 : null,
      reason: `[${language}] answer ${q.answer?.length ?? 0} chars; uploads read: ${read.join(",") || "none"}; ` +
        `listed: ${(q.uploads ?? []).length}`,
    };
  });
}

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
      if (req.method === "GET" && req.url === "/__last") return send(res, 200, last ?? {});
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        let body;
        try {
          body = JSON.parse(raw);
          last = body;
          const content = JSON.stringify({ marks: marks(body) });
          return send(res, 200, {
            id: "chatcmpl-mock",
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "mock",
            choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          });
        } catch (e) {
          return send(res, 400, { error: { message: String(e) } });
        }
      }
      send(res, 404, { error: { message: "not found" } });
    });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`mock AI on ${PORT}`));
