// A small stand-in for Ollama, the local AI the TL;DR of a news item may use (docs/ARCHITECTURE.md, "TL;DR in a
// news item"): the browser tests point the engine at it with POST /api/test/tldr, so no test ever asks a real
// Ollama. It listens on 127.0.0.1 only, on a free port.
//
//   GET  /api/version   {"version": "0.0.0-test"}
//   GET  /api/tags      the made-up list of models
//   POST /api/generate  {"model", "response", "done": true} after `delayMs`, or the `status` it was given; the
//                       response is `answer`, or what `answerOf(request body)` makes of the request when it is set
//
// `asked` gets each /api/tags and /api/generate request ({path, body}) as soon as its body has arrived (before
// the wait), so a test can wait for it; `aborted` counts the requests whose connection closed before the answer.

import { createServer } from "node:http";

const MB = 1_000_000;

export const DEFAULT_MODELS = [
  { name: "custom-helper:latest", size: 100 * MB },
  { name: "qwen2.5:3b", size: 1_900 * MB },
  { name: "gemma2:9b", size: 4_900 * MB },
  { name: "someone/qwen2.5:0.5b", size: 400 * MB },
];

export const DEFAULT_ANSWER = "Made-up summary one. <b>Made-up</b> sentence two & three.";

export async function startFakeOllama(options = {}) {
  const settings = { models: DEFAULT_MODELS, answer: DEFAULT_ANSWER, delayMs: 0, status: 200, ...options };
  const asked = [];
  const fake = { asked, aborted: 0, answered: 0 };

  const reply = (response, status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };

  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const path = new URL(request.url, "http://127.0.0.1").pathname;
      let body = null;
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
      } catch {
        body = null;
      }
      if (request.method === "GET" && path === "/api/version") {
        reply(response, 200, { version: "0.0.0-test" });
        return;
      }
      if (request.method === "GET" && path === "/api/tags") {
        asked.push({ path, body });
        reply(response, 200, {
          models: settings.models.map((model) => ({
            name: model.name, model: model.name, size: model.size, details: { family: "test" },
          })),
        });
        return;
      }
      if (request.method === "POST" && path === "/api/generate") {
        asked.push({ path, body });
        let done = false;
        const timer = setTimeout(() => {
          done = true;
          fake.answered++;
          if (settings.status !== 200) reply(response, settings.status, { error: "made-up trouble" });
          else {
            const answer = typeof settings.answerOf === "function" ? settings.answerOf(body) : settings.answer;
            reply(response, 200, { model: body?.model ?? "", response: answer, done: true });
          }
        }, settings.delayMs);
        response.on("close", () => {
          if (done) return;
          clearTimeout(timer);
          fake.aborted++;
        });
        return;
      }
      reply(response, 404, { error: "not here" });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return Object.assign(fake, {
    port,
    url: `http://127.0.0.1:${port}`,
    /** Changes the answers from now on: any of models, answer, answerOf, delayMs, status. */
    set(next) { Object.assign(settings, next); },
    /** The /api/generate requests seen so far. */
    generated() { return asked.filter((one) => one.path === "/api/generate"); },
    /** How many /api/tags requests were seen so far. */
    tagsAsked() { return asked.filter((one) => one.path === "/api/tags").length; },
    close() {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  });
}
