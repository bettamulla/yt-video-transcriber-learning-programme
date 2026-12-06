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
// Last-resort fallbacks only when discovery is unavailable.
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

function finalPrompt(tier, lens) {
  const lensLine = lensInstruction(lens);
  const base = `You distil a transcript for a learner using the 80/20 rule: return only the ~20% that delivers ~80% of the value.
${RUBRIC}
${ANTIPATTERNS}
${lensLine}
The input may be a raw transcript, extracted notes, or notes plus an outline.
Think briefly in "reasoning" (not shown to user) before answering, then return ONLY valid JSON, no markdown.`;

  if (tier === "long") {
    return `${base}
This is a LONG input (multi-hour / very large). Do NOT over-compress into a tiny summary. Give proportional coverage:
- a global master distil
- a part-by-part breakdown covering the full arc in order (each part gets its own 20%)
- a signal map showing where the highest-value content was
Return exactly this shape:
{"reasoning": string,
 "title": string,
 "thesis": string (one sentence central point),
 "keyFactors": string[] (8-15, ranked most important first, each self-contained and specific),
 "takeaways": string[] (6-10 actionable/memorable conclusions),
 "signalMap": [{"part": string, "value": "high"|"medium"|"low", "why": string}] (4-12 entries, in order),
 "parts": [{"title": string, "range": string, "summary": string (1-2 sentences), "keyPoints": string[] (3-6 specific points)}] (4-12 parts, in order),
 "flashcards": [{"q": string, "a": string}] (16-24, covering the whole video)}`;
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

function promptFor(mode, tier, lens) {
  if (mode === "extract") return EXTRACT_PROMPT;
  if (mode === "outline") return OUTLINE_PROMPT;
  if (mode === "critique") return CRITIQUE_PROMPT;
  if (mode === "ask") return ASK_PROMPT;
  if (mode === "final") return finalPrompt(tier, lens);
  return null;
}

async function callModel(model, system, text, maxTokens, timeoutMs = 25000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(1000, timeoutMs));
  try {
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
        messages: [
          { role: "system", content: system },
          { role: "user", content: text },
        ],
      }),
    });
    return r;
  } finally {
    clearTimeout(timer);
  }
}

let discCache = { at: 0, list: [] };
async function discover() {
  if (discCache.list.length && Date.now() - discCache.at < 10 * 60 * 1000) return discCache.list;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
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

async function tryModels(list, system, text, maxTokens, errors, deadline, perCallCap = 16000) {
  for (const model of list) {
    const remaining = deadline - Date.now();
    if (remaining < 4000) { errors.push("deadline reached"); break; }
    const perCall = Math.min(remaining - 1500, perCallCap);
    try {
      const r = await callModel(model, system, text, maxTokens, perCall);
      if (r.ok) {
        const d = await r.json();
        const out = d.choices?.[0]?.message?.content;
        if (out && out.trim()) return { out, model };
        errors.push(`${model}: empty`);
        continue;
      }
      if (r.status === 401 || r.status === 403) return { fatal: "NVIDIA rejected the API key" };
      errors.push(`${model}: ${r.status}${r.status === 404 || r.status === 410 ? " (retired)" : ""}`);
    } catch (e) {
      errors.push(`${model}: ${e.name === "AbortError" ? "timeout" : e.message}`);
    }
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
  const system = promptFor(mode, t, l);
  if (!system || typeof text !== "string" || !text.trim())
    return res.status(400).json({ error: "Bad request" });
  if (text.length > 40000) return res.status(413).json({ error: "Input too long" });

  const maxTokens =
    mode === "extract" ? 700 :
    mode === "outline" ? 1100 :
    mode === "critique" ? 700 :
    mode === "ask" ? 900 :
    t === "long" ? 4200 :
    t === "medium" ? 2800 : 2200;
  const errors = [];
  // Hard budget: Vercel kills the function at maxDuration (60s). Finish before that.
  const deadline = Date.now() + 55000;

  // Auto-discover the live catalog first (hard-capped at 8s). Pinned env models
  // lead, then discovered models ordered fastest-first so slow ones can't starve
  // the budget. Fall back to the static list only if discovery is unavailable.
  const live = await discover();
  const pool = live.length ? [...new Set([...ENV_MODELS, ...live])] : [...new Set([...ENV_MODELS, ...MODELS])];
  const ordered = [
    ...ENV_MODELS,
    ...pool.filter((m) => !ENV_MODELS.includes(m)).sort((a, b) => cheapScore(a) - cheapScore(b)),
  ];
  const perCallCap = mode === "final" ? 32000 : 16000;
  let hit = await tryModels(ordered, system, text, maxTokens, errors, deadline, perCallCap);
  if (hit?.fatal) return res.status(500).json({ error: hit.fatal });
  if (hit) return res.status(200).json({ text: hit.out, model: hit.model, tier: t });

  const joined = errors.join(" | ");
  const code = /: 429/.test(joined) ? 429 : 502;
  return res.status(code).json({ error: "All models failed -> " + joined });
};
