// Vercel serverless function. The NVIDIA key lives ONLY in Vercel env vars.
// Env: NVIDIA_API_KEY (required), APP_PASSCODE (optional, recommended),
//      NVIDIA_MODELS (optional, comma list pinned first)

const URL_ = "https://integrate.api.nvidia.com/v1/chat/completions";
// Pinned models from env are tried first; everything else is auto-discovered
// from NVIDIA's live /v1/models list so retired IDs never wedge the app.
const ENV_MODELS = (process.env.NVIDIA_MODELS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// Known-good models, always tried before discovered extras. A retired ID is
// cheap to skip (404/410), so keeping the list costs little and guarantees the
// models that worked before discovery existed still get a turn.
const MODELS = [
  "meta/llama-3.3-70b-instruct",
  "openai/gpt-oss-120b",
  "nvidia/nemotron-3-ultra-550b-a55b",
  "z-ai/glm-5.3-flash",
  "deepseek-ai/deepseek-v4.1-flash",
  "moonshotai/kimi-k3",
  "nvidia/nemotron-3.5-bolt-e4b",
];

function cheapScore(id) {
  const s = id.toLowerCase();
  let n = 0;
  if (s.includes("flash")) n -= 4;
  if (s.includes("lite") || s.includes("mini") || s.includes("small")) n -= 3;
  if (s.includes("8b") || s.includes("7b")) n -= 2;
  if (s.includes("70b") || s.includes("120b") || s.includes("ultra")) n += 2;
  return n;
}

const RUBRIC = `Quality bar:
- SPECIFIC: keep numbers, names, mechanisms, thresholds, examples.
- NON-OBVIOUS: capture insights a skimmer would miss, not topic labels.
- GROUNDED: only what the input supports. Never invent.
- USEFUL: a learner can explain or apply it.`;

const ANTIPATTERNS = `Avoid filler ("it's important to..."), vague advice, duplicated points, and unsupported claims.`;

const EXTRACT_PROMPT = `You compress transcript excerpts for a learner applying the Pareto principle.
${RUBRIC}
${ANTIPATTERNS}
From the excerpt, keep ONLY the highest-value ideas: core claims, facts, numbers, frameworks, causal explanations, actionable advice, and notable quotes.
Skip filler, greetings, sponsor reads, repetition and anecdotes with no lesson.
If timestamps appear in the text, preserve them.
Output at most 8 terse bullets, each starting with "- ". No preamble.`;

const OUTLINE_PROMPT = `You build a distillation outline from ordered notes extracted from a long transcript.
${RUBRIC}
${ANTIPATTERNS}
Return ONLY valid JSON, no markdown:
{"thesisThread": string (one sentence through-line),
 "signalMap": [{"part": string, "value": "high"|"medium"|"low", "why": string, "focus": string}] (cover the full input in order),
 "mustKeep": string[] (8-16 concrete facts/claims/numbers/names that must survive into the final distil)}
The signal map should honestly show where the real value is (high) vs setup/repetition/low-value sections (low).`;

const CRITIQUE_PROMPT = `You are a strict editor for a Pareto (80/20) distillation.
${RUBRIC}
${ANTIPATTERNS}
Given SOURCE NOTES and a DRAFT DISTIL (JSON), check for: unsupported claims, vagueness, duplicates, missed high-value specifics, and weak takeaways.
Return ONLY valid JSON, no markdown:
{"verdict":"pass"|"revise",
 "issues": string[] (max 8),
 "fixes": string[] (max 8 concrete fix instructions),
 "missing": string[] (max 6 important missing specifics)} 
Be harsh but fair. If it's already strong and grounded, return verdict "pass".`;

const ASK_PROMPT = `You answer questions using ONLY the user's saved distil sources provided.
Rules:
- Ground every answer in the sources. Cite source titles in brackets like [Source: ...].
- If sources don't contain enough info, say so clearly.
- Be direct, specific, and useful. Prefer concrete facts/names/numbers from sources.
- If sources conflict, point out the conflict.
- Do not invent facts.
Return plain text (not JSON).`;

function lensInstruction(lens) {
  const m = {
    standard: "",
    actionable: "LENS: Actionable only. Prioritize steps, decisions, rules, checklists, and what to do next. Minimize theory.",
    mental_models: "LENS: Mental models. Prioritize frameworks, heuristics, causal models, and how to think. Name the models clearly.",
    contrarian: "LENS: Contrarian/novel. Prioritize surprising, counterintuitive, or non-obvious claims. Drop generic advice.",
    quotes: "LENS: Quotable. Prioritize the most memorable lines, claims, and phrasing worth citing. Keep quotes faithful to the source.",
    study: "LENS: Study/exam. Prioritize definitions, distinctions, mechanisms, and testable facts. Flashcards should be precise."
  };
  return m[lens] || "";
}

function finalPrompt(tier, lens, part) {
  const lensLine = lensInstruction(lens);
  const base = `You distil a transcript for a learner using the 80/20 rule: return only the ~20% that delivers ~80% of the value.
${RUBRIC}
${ANTIPATTERNS}
${lensLine}
The input may be a raw transcript, extracted notes, or notes plus an outline.
Think briefly in "reasoning" (not shown to user) before answering, then return ONLY valid JSON, no markdown.`;

  if (tier === "long") {
    // A long distil is produced by three separate calls so each one fits the
    // serverless time budget. Each part returns only its own slice of the JSON.
    const common = `${base}
This is a LONG input (multi-hour / very large). You are producing ONE PART of a larger distil; other calls produce the rest, so do not try to summarise everything here. Keep proportional coverage across the full input.`;
    if (part === "map") {
      return `${common}
Return exactly this shape:
{"signalMap": [{"part": string, "value": "high"|"medium"|"low", "why": string}] (4-12 entries, in order, covering the full input),
 "parts": [{"title": string, "range": string, "summary": string (1-2 sentences), "keyPoints": string[] (3-6 specific points)}] (4-12 parts, in order, covering the full arc)}`;
    }
    if (part === "cards") {
      return `${common}
Return exactly this shape:
{"flashcards": [{"q": string, "a": string}] (16-24, covering the whole input)}`;
    }
    return `${common}
Return exactly this shape:
{"title": string,
 "thesis": string (one sentence central point),
 "keyFactors": string[] (8-15, ranked most important first, each self-contained and specific),
 "takeaways": string[] (6-10 actionable/memorable conclusions)}`;
  }

  if (tier === "medium") {
    return `${base}
This is a MEDIUM input. Give slightly expanded coverage.
Return exactly this shape:
{"reasoning": string,
 "title": string,
 "thesis": string (one sentence central point),
 "keyFactors": string[] (7-14, ranked most important first, each self-contained and specific),
 "takeaways": string[] (5-10 actionable/memorable conclusions),
 "signalMap": [{"part": string, "value": "high"|"medium"|"low", "why": string}] (3-8 entries, in order),
 "flashcards": [{"q": string, "a": string}] (12-18)}`;
  }

  return `${base}
Return exactly this shape:
{"reasoning": string,
 "title": string,
 "thesis": string (one sentence central point),
 "keyFactors": string[] (5-10, ranked most important first, each self-contained and specific),
 "takeaways": string[] (3-7 actionable/memorable conclusions),
 "flashcards": [{"q": string, "a": string}] (up to 10)}`;
}

function promptFor(mode, tier, lens, part) {
  if (mode === "extract") return EXTRACT_PROMPT;
  if (mode === "outline") return OUTLINE_PROMPT;
  if (mode === "critique") return CRITIQUE_PROMPT;
  if (mode === "ask") return ASK_PROMPT;
  if (mode === "final") return finalPrompt(tier, lens, part);
  return null;
}

// Timeouts are injectable so tests can prove the first-token window without
// waiting 25 real seconds. Production always uses the defaults.
const TTFT_MS = Number(process.env.AI_TTFT_MS) || 25000;
const IDLE_MS = Number(process.env.AI_IDLE_MS) || 15000;
// Total request budget, kept under Vercel's maxDuration. Injectable for tests.
const BUDGET_MS = Number(process.env.AI_DEADLINE_MS) || 55000;
// Never spend so long on one model that the remaining models get no shot: a
// stalled model is capped so at least this much budget survives for a fallback.
const FALLBACK_RESERVE_MS = 4000;

// Streams the completion and aborts on inactivity, not total time: a slow but
// working model keeps going until the global deadline, while a hung one is
// abandoned quickly so the next model gets a turn. Before the first token the
// window is measured from the request start (TTFT_MS); after it, every chunk
// must arrive within IDLE_MS. Re-arming with the idle window before the first
// read would silently shrink the first-token window, so keep the two phases
// distinct.
async function callModel(model, system, text, maxTokens, deadline, ttftMs = TTFT_MS) {
  const ctl = new AbortController();
  let timer = null;
  const startedAt = Date.now();
  let lastAt = startedAt;
  let pieces = 0;
  const arm = (ms) => { if (timer) clearTimeout(timer); timer = setTimeout(() => ctl.abort(), Math.max(0, ms)); };
  try {
    arm(Math.min(deadline - Date.now() - 1000, ttftMs));
    const r = await fetch(URL_, {
      method: "POST",
      signal: ctl.signal,
      headers: {
        Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: maxTokens,
        stream: true,
        messages: [
          { role: "system", content: system },
          { role: "user", content: text },
        ],
      }),
    });
    if (!r.ok || !r.body) return { status: r.status };
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "", out = "";
    while (true) {
      const remaining = deadline - Date.now() - 1000;
      if (remaining < 1500) {
        ctl.abort();
        const secs = ((Date.now() - (pieces ? lastAt : startedAt)) / 1000).toFixed(1);
        return {
          error: new Error("deadline"),
          timeout: pieces
            ? `timeout after ${secs}s (mid-stream, ${pieces} tokens)`
            : `timeout after ${secs}s (before first token)`,
        };
      }
      // First token: this attempt's TTFT window, counted from the request
      // start. Afterwards: the idle window, re-armed per chunk.
      arm(Math.min(remaining, pieces === 0 ? startedAt + ttftMs - Date.now() : IDLE_MS));
      const { done, value } = await reader.read();
      if (done) break;
      lastAt = Date.now();
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const ev = JSON.parse(payload);
          const delta = ev.choices?.[0]?.delta?.content;
          if (delta) { out += delta; pieces++; }
        } catch {}
      }
    }
    return { ok: true, out };
  } catch (e) {
    // Some runtimes surface an abort as TypeError/DOMException rather than an
    // AbortError, so the controller's own state is the source of truth.
    if (e.name === "AbortError" || ctl.signal.aborted) {
      const secs = ((Date.now() - (pieces ? lastAt : startedAt)) / 1000).toFixed(1);
      return {
        error: e,
        timeout: pieces
          ? `timeout after ${secs}s (mid-stream, ${pieces} tokens)`
          : `timeout after ${secs}s (before first token)`,
      };
    }
    return { error: e };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let discCache = { at: 0, list: [] };
async function discover() {
  if (discCache.list.length && Date.now() - discCache.at < 10 * 60 * 1000) return discCache.list;
  const ctl = new AbortController();
  // Short cap: discovery is an optimisation, and on Vercel every cold invoke
  // pays it again (the in-memory cache does not survive between functions).
  const timer = setTimeout(() => ctl.abort(), 2000);
  try {
    const r = await fetch("https://integrate.api.nvidia.com/v1/models", {
      signal: ctl.signal,
      headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` },
    });
    if (!r.ok) return [];
    const d = await r.json();
    const bad = /embed|rerank|guard|safety|reward|vision|-vl|clip|parse|retriev|riva|fugatto|cosmos|stable|flux|image|asr|tts|speech|code-?gemma|bge/i;
    const good = /instruct|chat|gpt-oss|glm|kimi|deepseek|nemotron|llama|qwen|mistral|flash/i;
    const list = (d.data || []).map((m) => m.id).filter((id) => good.test(id) && !bad.test(id));
    discCache = { at: Date.now(), list };
    return list;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function tryModels(list, system, text, maxTokens, errors, deadline) {
  for (const model of list) {
    const remaining = deadline - Date.now();
    if (remaining < 4000) { errors.push("deadline reached"); break; }
    // Share the budget instead of giving every model the full first-token
    // window: two stalled models must not consume the whole request and leave
    // the rest at zero seconds. With plenty of budget this is just TTFT_MS.
    const ttft = Math.min(TTFT_MS, Math.max(1000, remaining - FALLBACK_RESERVE_MS));
    const res = await callModel(model, system, text, maxTokens, deadline, ttft);
    if (res.ok) {
      if (res.out && res.out.trim()) return { out: res.out, model };
      errors.push(`${model}: empty`);
      continue;
    }
    if (res.status) {
      if (res.status === 401 || res.status === 403) return { fatal: "NVIDIA rejected the API key" };
      errors.push(`${model}: ${res.status}${res.status === 404 || res.status === 410 ? " (retired)" : ""}`);
      continue;
    }
    errors.push(`${model}: ${res.timeout || res.error?.message || "failed"}`);
  }
  return null;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!process.env.NVIDIA_API_KEY)
    return res.status(500).json({ error: "NVIDIA_API_KEY is not set in Vercel" });

  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers["x-passcode"] !== pass)
    return res.status(401).json({ error: "Wrong passcode" });

  const { mode, text, tier, lens } = req.body || {};
  const t = ["short", "medium", "long"].includes(tier) ? tier : "short";
  const l = ["standard","actionable","mental_models","contrarian","quotes","study"].includes(lens) ? lens : "standard";
  // Long distils are split across three calls (core / map / cards). An old
  // client that sends no part gets the core slice instead of one oversized job.
  let part = req.body?.part;
  if (mode === "final") {
    if (part == null || part === "") part = t === "long" ? "core" : undefined;
    if (part !== undefined && !["core", "map", "cards"].includes(part))
      return res.status(400).json({ error: "Bad part" });
  } else {
    part = undefined;
  }
  const system = promptFor(mode, t, l, part);
  if (!system || typeof text !== "string" || !text.trim())
    return res.status(400).json({ error: "Bad request" });
  // Final calls get pre-capped notes; other modes (ask) legitimately send more.
  if (text.length > (mode === "final" ? 20000 : 40000)) return res.status(413).json({ error: "Input too long" });

  const maxTokens =
    mode === "extract" ? 700 :
    mode === "outline" ? 1100 :
    mode === "critique" ? 700 :
    mode === "ask" ? 900 :
    t === "long" ? (part === "map" ? 1600 : part === "cards" ? 900 : 1200) :
    t === "medium" ? 2800 : 2200;
  const errors = [];
  // Hard budget: Vercel kills the function at maxDuration (60s). Finish before that.
  const deadline = Date.now() + BUDGET_MS;

  // Pinned env models lead, then the known-good static list, then anything new
  // from the live catalog. Discovery only adds options; it never removes the
  // models that already worked. Extras are ordered fastest-first.
  const live = await discover();
  const known = [...new Set([...ENV_MODELS, ...MODELS])];
  const extras = live.filter((m) => !known.includes(m)).sort((a, b) => cheapScore(a) - cheapScore(b));
  const ordered = [...known, ...extras];
  let hit = await tryModels(ordered, system, text, maxTokens, errors, deadline);
  if (hit?.fatal) return res.status(500).json({ error: hit.fatal });
  if (hit) return res.status(200).json({ text: hit.out, model: hit.model, tier: t });

  const joined = errors.join(" | ");
  const code = /: 429/.test(joined) ? 429 : 502;
  const label = mode + (part ? `/${part}` : "");
  return res.status(code).json({ error: `All models failed (${label}) -> ` + joined });
};
