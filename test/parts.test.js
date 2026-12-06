// Proves the long-video split: each part gets its own prompt shape and token
// budget, an unknown part is rejected, and the per-mode input limits hold.
const { test } = require("node:test");
const assert = require("node:assert");
const { okStream, run } = require("../test-support/helpers.js");
const handler = require("../api/ai.js");

let seen = [];
function mock(reply = '{"title":"ok"}') {
  seen = [];
  global.fetch = async (url, opts) => {
    if (String(url).includes("/v1/models"))
      return new Response(JSON.stringify({ data: [{ id: "m-one" }] }), { status: 200 });
    seen.push(JSON.parse(opts.body));
    return okStream(reply);
  };
}
const system = () => seen[0].messages[0].content;
const body = (extra) => ({ mode: "final", text: "a transcript", tier: "long", ...extra });

test("long without a part defaults to the core slice, never one oversized job", async () => {
  mock();
  const res = await run(handler, body({}));
  assert.equal(res.statusCode, 200);
  assert.equal(seen.length, 1);
  assert.match(system(), /keyFactors/);
  assert.match(system(), /takeaways/);
  assert.doesNotMatch(system(), /"flashcards"/);
  assert.equal(seen[0].max_tokens, 1200);
});

test("map part asks only for the signal map and part breakdown", async () => {
  mock('{"signalMap":[],"parts":[]}');
  const res = await run(handler, body({ part: "map" }));
  assert.equal(res.statusCode, 200);
  assert.match(system(), /signalMap/);
  assert.match(system(), /"parts"/);
  assert.doesNotMatch(system(), /flashcards/);
  assert.equal(seen[0].max_tokens, 1600);
});

test("cards part asks only for flashcards", async () => {
  mock('{"flashcards":[]}');
  const res = await run(handler, body({ part: "cards" }));
  assert.equal(res.statusCode, 200);
  assert.match(system(), /flashcards/);
  assert.doesNotMatch(system(), /signalMap/);
  assert.equal(seen[0].max_tokens, 900);
});

test("an unknown part is rejected before any model call", async () => {
  mock();
  const res = await run(handler, body({ part: "everything" }));
  assert.equal(res.statusCode, 400);
  assert.equal(seen.length, 0);
});

test("final calls are capped at 20k chars", async () => {
  mock();
  const tooLong = await run(handler, body({ text: "x".repeat(20001) }));
  assert.equal(tooLong.statusCode, 413);
  const justFine = await run(handler, body({ text: "x".repeat(19999) }));
  assert.equal(justFine.statusCode, 200);
});

test("ask mode may still send a large source bundle", async () => {
  mock("answer");
  const res = await run(handler, { mode: "ask", text: "x".repeat(25000) });
  assert.equal(res.statusCode, 200);
});

test("short, medium and extract keep their existing budgets", async () => {
  mock();
  await run(handler, { mode: "final", text: "t", tier: "short" });
  assert.equal(seen.at(-1).max_tokens, 2200);
  await run(handler, { mode: "final", text: "t", tier: "medium" });
  assert.equal(seen.at(-1).max_tokens, 2800);
  await run(handler, { mode: "extract", text: "t" });
  assert.equal(seen.at(-1).max_tokens, 700);
});
