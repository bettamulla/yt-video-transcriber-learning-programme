// Proves the timeout phases: the first token gets the full TTFT window, later
// chunks get the idle window, and every timeout says which phase it hit.
// AI_TTFT_MS / AI_IDLE_MS are shrunk so the test runs in milliseconds.
process.env.AI_TTFT_MS = "1000";
process.env.AI_IDLE_MS = "400";

const { test } = require("node:test");
const assert = require("node:assert");
const { okStream, delayedStream, stallingStream, silentStream, run } = require("../test-support/helpers.js");
const handler = require("../api/ai.js");

const catalog = (ids) =>
  new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });

test("first token arriving after the idle window but within TTFT still succeeds", async () => {
  // Regression: the old code re-armed 12s (here: IDLE_MS) before the first
  // read, so a token at 700ms was killed at 400ms.
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models")) return catalog(["meta/llama-3.3-70b-instruct"]);
    return delayedStream(700, undefined, opts.signal);
  };
  const res = await run(handler, { mode: "final", text: "hello world", tier: "short" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.text, '{"title":"slow ok"}');
});

test("mid-stream stall aborts with a self-describing timeout", async () => {
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models")) return catalog(["meta/llama-3.3-70b-instruct"]);
    return stallingStream(opts.signal);
  };
  const res = await run(handler, { mode: "final", text: "hello world", tier: "short" });
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /meta\/llama-3\.3-70b-instruct: timeout after [\d.]+s \(mid-stream, 1 tokens\)/);
});

test("no output at all reports 'before first token'", async () => {
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models")) return catalog(["meta/llama-3.3-70b-instruct"]);
    return silentStream(opts.signal);
  };
  const res = await run(handler, { mode: "final", text: "hello world", tier: "short" });
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /meta\/llama-3\.3-70b-instruct: timeout after [\d.]+s \(before first token\)/);
});

test("a fast stream is unaffected", async () => {
  global.fetch = async (url) => {
    if (String(url).includes("/v1/models")) return catalog(["m-fast"]);
    return okStream('{"title":"fast"}');
  };
  const res = await run(handler, { mode: "final", text: "hello world", tier: "short" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.text, '{"title":"fast"}');
});
