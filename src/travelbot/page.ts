/** Tiny chat page. Text is only ever set with textContent. */
export const PAGE = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Travel bot (demo)</title>
<style>body{font-family:system-ui;max-width:36rem;margin:0 auto;padding:1rem}
p{white-space:pre-wrap;padding:.5rem .75rem;border-radius:.5rem;background:#8882}p.me{background:#36c3}
form{display:flex;gap:.5rem}input{flex:1;font:inherit;padding:.5rem}button{font:inherit}</style>
<h1>Travel bot</h1><small>Demo with made-up data. No login, no payment.</small>
<div id="log"></div>
<form id="chat-form"><input id="message" maxlength="500" autocomplete="off" required><button>Send</button></form>
<script>
const log = document.getElementById("log");
const form = document.getElementById("chat-form");
const input = document.getElementById("message");
let sessionId;

function addMessage(text, cssClass) {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  paragraph.className = cssClass;
  log.appendChild(paragraph);
  paragraph.scrollIntoView();
}

async function askBot(message) {
  const response = await fetch("chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId, message }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error);
  }
  sessionId = data.sessionId;
  return data.reply;
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const message = input.value.trim();
  if (!message) {
    return;
  }
  input.value = "";
  addMessage(message, "me");
  try {
    addMessage(await askBot(message), "");
  } catch (error) {
    addMessage("Error: " + error.message, "");
  }
};
</script></html>`;
