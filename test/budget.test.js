// Proves the model ordering and the shared time budget. Regression: when
// discovery succeeded, the static known-good list was dropped and discovered
// "flash" models were tried first; two stalled models then ate the whole
// request and everything after them got zero seconds.
process.env.AI_TTFT_MS = "4000";
process.env.AI_DEADLINE_MS = "6000";

const { test } = require("node:test");
const assert = require("node:assert");
const { okStream, silentStream, run } = require("../test-support/helpers.js");
const handler = require("../api/ai.js");

const catalog = (ids) =>
  new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });

test("known-good static models are tried before discovered extras", async () => {
  const tried = [];
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models")) return catalog(["acme/shiny-flash-model"]);
    const { model } = JSON.parse(opts.body);
    tried.push(model);
    return okStream('{"title":"ok"}');
  };
  const res = await run(handler, { mode: "final", text: "hello", tier: "short" });
  assert.equal(res.statusCode, 200);
  // Discovery only adds options; it must never preempt the static list.
  assert.equal(tried[0], "meta/llama-3.3-70b-instruct");
});

test("a stalled model leaves budget for the rest of the request", async () => {
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models")) return catalog(["acme/shiny-flash-model"]);
    return silentStream(opts.signal);
  };
  const started = Date.now();
  const res = await run(handler, { mode: "final", text: "hello", tier: "short" });
  const elapsed = Date.now() - started;
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /before first token/);
  // Without budget sharing this waits out the full first-token window (4s
  // here); with it, the attempt is capped so a fallback still fits.
  assert.ok(elapsed < 3000, `took ${elapsed}ms; the first model kept the whole budget`);
});
