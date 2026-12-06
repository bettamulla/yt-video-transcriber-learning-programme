// Vercel serverless function. The NVIDIA key lives ONLY in Vercel env vars.
// Env: NVIDIA_API_KEY (required), APP_PASSCODE (optional, recommended),
//      NVIDIA_MODELS (optional, comma list, tried in order)

const URL_ = "https://integrate.api.nvidia.com/v1/chat/completions";
const MODELS = (
  process.env.NVIDIA_MODELS ||
  "meta/llama-3.3-70b-instruct,meta/llama-3.1-70b-instruct,nvidia/llama-3.1-nemotron-70b-instruct"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const PROMPTS = {
  extract: `You compress transcript excerpts for a learner applying the Pareto principle.
From the excerpt, keep ONLY the highest-value ideas: core claims, facts, numbers, frameworks, causal explanations, actionable advice.
Skip filler, greetings, sponsor reads, repetition and anecdotes with no lesson.
Output at most 8 terse bullets, each starting with "- ". No preamble.`,

  final: `You distil a video for a learner using the 80/20 rule: return only the ~20% of content that delivers ~80% of the value.
The input is either a raw transcript or ordered bullet notes extracted from one.
Return ONLY valid JSON, no markdown, in exactly this shape:
{"title": string (short, inferred),
 "thesis": string (one sentence: the video's central point),
 "keyFactors": string[] (5-10 items, ranked most important first, each a self-contained sentence),
 "takeaways": string[] (3-7 actionable or memorable conclusions),
 "flashcards": [{"q": string, "a": string}] (up to 10, testing the most important ideas)}
Keep numbers, names and specifics. Never invent anything the input does not support.`,
};

async function callModel(model, system, text, maxTokens) {
  const r = await fetch(URL_, {
    method: "POST",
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
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!process.env.NVIDIA_API_KEY)
    return res.status(500).json({ error: "NVIDIA_API_KEY is not set in Vercel" });

  const pass = process.env.APP_PASSCODE;
  if (pass && req.headers["x-passcode"] !== pass)
    return res.status(401).json({ error: "Wrong passcode" });

  const { mode, text } = req.body || {};
  if (!PROMPTS[mode] || typeof text !== "string" || !text.trim())
    return res.status(400).json({ error: "Bad request" });
  if (text.length > 40000) return res.status(413).json({ error: "Input too long" });

  const maxTokens = mode === "extract" ? 700 : 2200;
  let lastErr = "No model responded";
  let status = 502;

  for (const model of MODELS) {
    try {
      const r = await callModel(model, PROMPTS[mode], text, maxTokens);
      if (r.ok) {
        const d = await r.json();
        const out = d.choices?.[0]?.message?.content;
        if (out) return res.status(200).json({ text: out, model });
        lastErr = "Empty response";
        continue;
      }
      status = r.status;
      lastErr = `${model}: HTTP ${r.status}`;
      if (r.status === 401 || r.status === 403)
        return res.status(500).json({ error: "NVIDIA rejected the API key" });
      if (r.status === 402)
        return res.status(402).json({ error: "NVIDIA free credits exhausted" });
      // 404 / 400 / 429 / 5xx: try the next model
    } catch (e) {
      lastErr = `${model}: ${e.message}`;
    }
  }
  return res.status(status === 429 ? 429 : 502).json({ error: lastErr });
};
