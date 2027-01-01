"use strict";
// A tiny OpenAI compatible server for the gateway test. It answers a chat request with the intent
// "book" if the customer's message says so and with "search" otherwise, counts the calls per model and can be told to fail for the primary and the backup model.
//   GET  /stats    -> the call counts and the failure switches
//   POST /control  -> {"failPrimary": true|false, "failBackup": true|false, "delayMs": 0, "reset": true}
//   POST /v1/chat/completions
const http = require("node:http");

const PORT = 8080;
const PRIMARY = "fake-primary";
const BACKUP = "fake-backup";

const state = { calls: { [PRIMARY]: 0, [BACKUP]: 0 }, failPrimary: false, failBackup: false, delayMs: 0 };

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function readJson(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

function intentOf(messages) {
  const text = messages?.findLast((message) => message.role === "user")?.content ?? "";
  return /\bbook\b/i.test(text) ? "book" : "search";
}

function chatCompletion(model, messages) {
  const answer = JSON.stringify({ intent: intentOf(messages) });
  return {
    id: `fake-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function applyControl(body) {
  if (typeof body.failPrimary === "boolean") {
    state.failPrimary = body.failPrimary;
  }
  if (typeof body.failBackup === "boolean") {
    state.failBackup = body.failBackup;
  }
  if (typeof body.delayMs === "number") {
    state.delayMs = body.delayMs;
  }
  if (body.reset === true) {
    state.calls[PRIMARY] = 0;
    state.calls[BACKUP] = 0;
  }
}

function isSwitchedOff(model) {
  return (model === PRIMARY && state.failPrimary) || (model === BACKUP && state.failBackup);
}

async function handleChat(request, response) {
  const { model, messages } = await readJson(request);
  if (model in state.calls) {
    state.calls[model] += 1;
  }
  // A slow model lets messages pile up in the queue, for the scaling test.
  await new Promise((resolve) => setTimeout(resolve, state.delayMs));
  if (isSwitchedOff(model)) {
    sendJson(response, 500, {
      error: { message: `the model ${model} is switched off`, type: "server_error" },
    });
    return;
  }
  sendJson(response, 200, chatCompletion(model, messages));
}

const server = http.createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/stats") {
    sendJson(response, 200, state);
    return;
  }
  if (request.method === "POST" && request.url === "/control") {
    applyControl(await readJson(request));
    sendJson(response, 200, state);
    return;
  }
  if (request.method === "POST" && request.url === "/v1/chat/completions") {
    await handleChat(request, response);
    return;
  }
  sendJson(response, 404, { error: "not found" });
});

server.listen(PORT, "0.0.0.0", () => console.log(`fake provider on ${PORT}`));
