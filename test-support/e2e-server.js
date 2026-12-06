// End-to-end harness: serves the real app and runs the real api/ai.js handler,
// with only NVIDIA's API mocked at the fetch layer. The browser talks to this
// server exactly like it talks to Vercel.
//
//   node test-support/e2e-server.js [port]
//
// Control endpoints for scenarios:
//   POST /__fail  {"part":"map"}  -> that part answers 502 for every model
//   POST /__fail  {"part":null}   -> reset
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

process.env.NVIDIA_API_KEY = "e2e-key";
process.env.APP_PASSCODE = "";

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.argv[2]) || 4173;
const handler = require(path.join(ROOT, "api", "ai.js"));

/* ---------- Mocked NVIDIA ---------- */
let failPart = null;
const calls = [];

const MODELS = ["meta/llama-3.3-70b-instruct"];

function modeOf(messages) {
  const sys = messages.find((m) => m.role === "system")?.content || "";
  if (sys.includes("You compress transcript excerpts")) return "extract";
  if (sys.includes("You build a distillation outline")) return "outline";
  if (sys.includes("strict editor")) return "critique";
  if (sys.includes("You answer questions")) return "ask";
  if (sys.includes("You distil a transcript")) {
    // Only the long prompt is split into parts; medium/short ask for the whole
    // shape in one call, so they must not be mistaken for a part.
    if (!sys.includes("ONE PART")) return "whole";
    if (sys.includes('"flashcards"')) return "cards";
    if (sys.includes('"signalMap"')) return "map";
    return "core";
  }
  return "unknown";
}

function replyFor(mode) {
  if (mode === "extract") {
    return "- Confirm the appointment time and restate the goal.\n- Handle the objection with a question, not a rebuttal.\n- Book the next concrete step before ending the call.\n- Keep the tone warm but assume the close.";
  }
  if (mode === "outline") {
    return JSON.stringify({
      thesisThread: "Appointment setting is a repeatable pipeline, not a personality trait.",
      signalMap: [
        { part: "Opening", value: "high", why: "sets the frame", focus: "goal restatement" },
        { part: "Objections", value: "high", why: "core skill", focus: "question-first handling" },
      ],
      mustKeep: ["Confirm the time", "Ask before answering an objection", "Always book the next step"],
    });
  }
  if (mode === "critique") {
    return JSON.stringify({ verdict: "pass", issues: [], fixes: [], missing: [] });
  }
  if (mode === "ask") return "The sources say: confirm, qualify, book.";
  if (mode === "whole") {
    return JSON.stringify({
      title: "E2E Whole Distil",
      thesis: "One-call distil for short and medium inputs.",
      keyFactors: ["Confirm the time", "Ask before answering"],
      takeaways: ["Book the next step"],
      signalMap: [{ part: "All", value: "high", why: "dense" }],
      flashcards: [{ q: "What ends every call?", a: "A booked next step." }],
    });
  }
  if (mode === "map") {
    return JSON.stringify({
      signalMap: [
        { part: "Opening", value: "high", why: "sets the frame" },
        { part: "Objection handling", value: "high", why: "the core skill" },
        { part: "Closing", value: "medium", why: "short but decisive" },
      ],
      parts: [
        { title: "Frame the call", range: "0:00-45:00", summary: "Restate the goal and confirm the time.", keyPoints: ["Confirm the time", "State the outcome"] },
        { title: "Handle objections", range: "45:00-3:30:00", summary: "Ask before answering.", keyPoints: ["Ask what is behind the objection", "Answer with one specific"] },
        { title: "Book the next step", range: "3:30:00-6:57:25", summary: "Always leave with a scheduled next action.", keyPoints: ["Propose two times", "Send the confirmation"] },
      ],
    });
  }
  if (mode === "cards") {
    return JSON.stringify({
      flashcards: [
        { q: "What should you do before answering an objection?", a: "Ask a question to find the real concern." },
        { q: "How should every call end?", a: "With the next concrete step booked." },
      ],
    });
  }
  // core
  return JSON.stringify({
    title: "E2E Long Distil",
    thesis: "Appointment setting is a repeatable process built on confirming, qualifying and booking.",
    keyFactors: ["Confirm the time up front", "Handle objections with questions", "Always book the next step"],
    takeaways: ["Warm tone, direct close", "One specific answer per objection"],
  });
}

function sseResponse(text, signal) {
  const enc = new TextEncoder();
  const pieces = [];
  for (let i = 0; i < text.length; i += 120) pieces.push(text.slice(i, i + 120));
  let i = 0;
  let ctrl;
  const body = new ReadableStream({
    start(controller) {
      ctrl = controller;
      const tick = () => {
        if (signal?.aborted) {
          try { controller.error(Object.assign(new Error("aborted"), { name: "AbortError" })); } catch {}
          return;
        }
        if (i < pieces.length) {
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[i++] } }] })}\n\n`));
          setTimeout(tick, 5);
        } else {
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        }
      };
      tick();
    },
  });
  signal?.addEventListener("abort", () => {
    try { ctrl.error(Object.assign(new Error("aborted"), { name: "AbortError" })); } catch {}
  });
  return new Response(body, { status: 200 });
}

global.fetch = async (url, opts = {}) => {
  if (String(url).includes("/v1/models")) {
    return new Response(JSON.stringify({ data: MODELS.map((id) => ({ id })) }), { status: 200 });
  }
  const body = JSON.parse(opts.body);
  const mode = modeOf(body.messages);
  if (mode === "map" && failPart === "map") return new Response("boom", { status: 502 });
  if (mode === "cards" && failPart === "cards") return new Response("boom", { status: 502 });
  calls.push({ mode, chars: (body.messages.find((m) => m.role === "user")?.content || "").length });
  return sseResponse(replyFor(mode), opts.signal);
};

/* ---------- Static files + handler ---------- */
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".md": "text/markdown; charset=utf-8" };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/__fail" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try { failPart = JSON.parse(raw || "{}").part || null; } catch { failPart = null; }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ failPart }));
    });
    return;
  }
  if (url.pathname === "/__transcript") {
    const p = process.env.E2E_TRANSCRIPT;
    if (!p) {
      res.writeHead(404);
      res.end("no transcript");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    fs.createReadStream(p).pipe(res);
    return;
  }
  if (url.pathname === "/__state") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ failPart, calls }));
    return;
  }
  if (url.pathname === "/__reset" && req.method === "POST") {
    calls.length = 0;
    failPart = null;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === "/api/ai" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const reqObj = { method: "POST", body: JSON.parse(raw || "{}"), headers: req.headers };
      const resObj = {
        statusCode: 200,
        status(c) { this.statusCode = c; res.statusCode = c; return this; },
        json(o) { res.writeHead(this.statusCode, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); return this; },
      };
      Promise.resolve(handler(reqObj, resObj)).catch((e) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(e && e.message || e) }));
      });
    });
    return;
  }
  let file = url.pathname === "/" ? "/index.html" : url.pathname;
  file = path.join(ROOT, decodeURIComponent(file));
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});

server.listen(PORT, () => console.log(`e2e server on http://localhost:${PORT}`));
