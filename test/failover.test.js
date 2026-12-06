// Proves the failover paths survived the split: retired models are skipped,
// empty streams move on, discovery outages fall back to the static list, and
// an exhausted pool reports per-model detail.
const { test } = require("node:test");
const assert = require("node:assert");
const { okStream, emptyStream, run } = require("../test-support/helpers.js");
const handler = require("../api/ai.js");

const catalog = (ids) =>
  new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });

test("discovery unavailable still works via the static fallback list", async () => {
  global.fetch = async (url) => {
    if (String(url).includes("/v1/models")) return new Response("nope", { status: 500 });
    return okStream('{"title":"fallback"}');
  };
  const res = await run(handler, { mode: "final", text: "hello", tier: "short" });
  assert.equal(res.statusCode, 200);
});

test("a retired model (410) is skipped and the next one answers", async () => {
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models"))
      return catalog(["z-ai/glm-5.3-flash"]);
    const { model } = JSON.parse(opts.body);
    if (model === "meta/llama-3.3-70b-instruct") return new Response("gone", { status: 410 });
    return okStream('{"title":"ok"}');
  };
  const res = await run(handler, { mode: "final", text: "hello", tier: "short" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.model, "openai/gpt-oss-120b");
});

test("an empty stream moves on to the next model", async () => {
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models"))
      return catalog(["z-ai/glm-5.3-flash"]);
    const { model } = JSON.parse(opts.body);
    if (model === "meta/llama-3.3-70b-instruct") return emptyStream();
    return okStream('{"title":"ok"}');
  };
  const res = await run(handler, { mode: "final", text: "hello", tier: "short" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.model, "openai/gpt-oss-120b");
});

test("every model retired reports 502 with the retired markers", async () => {
  global.fetch = async (url) => {
    if (String(url).includes("/v1/models")) return catalog(["z-ai/glm-5.3-flash"]);
    return new Response("gone", { status: 410 });
  };
  const res = await run(handler, { mode: "final", text: "hello", tier: "short" });
  assert.equal(res.statusCode, 502);
  assert.match(res.body.error, /\(retired\)/);
});

test("a rejected API key is fatal and clearly reported", async () => {
  global.fetch = async (url) => {
    if (String(url).includes("/v1/models")) return catalog(["z-ai/glm-5.3-flash"]);
    return new Response("no", { status: 401 });
  };
  const res = await run(handler, { mode: "final", text: "hello", tier: "short" });
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /rejected the API key/);
});
