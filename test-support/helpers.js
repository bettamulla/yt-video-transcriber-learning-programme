// Shared mocks for the Vercel handler tests. No dependencies: Node's own
// fetch/Response/ReadableStream are enough to stand in for NVIDIA's API.
process.env.NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || "test-key";
process.env.APP_PASSCODE = "";

const enc = new TextEncoder();

function sse(chunks, { close = true } = {}) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(enc.encode(c));
        if (close) controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
  );
}

function delta(content) {
  return `data: {"choices":[{"delta":{"content":${JSON.stringify(content)}}}]}\n\n`;
}

function okStream(content = '{"title":"ok"}') {
  return sse([delta(content), "data: [DONE]\n\n"]);
}

function emptyStream() {
  return sse(["data: [DONE]\n\n"]);
}

// Sends one token after delayMs, then closes. Used to prove the first-token
// window is honoured instead of being overwritten by the idle window.
function delayedStream(delayMs, content = '{"title":"slow ok"}', signal) {
  let ctrl;
  const body = new ReadableStream({
    start(controller) {
      ctrl = controller;
      setTimeout(() => {
        try {
          controller.enqueue(enc.encode(delta(content)));
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        } catch {}
      }, delayMs);
    },
  });
  signal?.addEventListener("abort", () => {
    try {
      const e = new Error("aborted");
      e.name = "AbortError";
      ctrl.error(e);
    } catch {}
  });
  return new Response(body, { status: 200 });
}

// Sends one token immediately, then never delivers anything else.
function stallingStream(signal) {
  let ctrl;
  const body = new ReadableStream({
    start(c) {
      ctrl = c;
      c.enqueue(enc.encode(delta("partial")));
    },
    pull() {
      return new Promise(() => {});
    },
  });
  signal?.addEventListener("abort", () => {
    try {
      const e = new Error("aborted");
      e.name = "AbortError";
      ctrl.error(e);
    } catch {}
  });
  return new Response(body, { status: 200 });
}

// A stream that never sends a single byte.
function silentStream(signal) {
  let ctrl;
  const body = new ReadableStream({
    start(c) {
      ctrl = c;
    },
    pull() {
      return new Promise(() => {});
    },
  });
  signal?.addEventListener("abort", () => {
    try {
      ctrl.error(new Error("aborted"));
    } catch {}
  });
  return new Response(body, { status: 200 });
}

function makeRes() {
  return {
    statusCode: 0,
    body: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(o) {
      this.body = o;
      return this;
    },
  };
}

async function run(handler, body) {
  const res = makeRes();
  await handler({ method: "POST", body, headers: {} }, res);
  return res;
}

module.exports = {
  sse, delta, okStream, emptyStream, delayedStream, stallingStream, silentStream,
  makeRes, run,
};
