/** Tiny chat page. Text is only ever set with textContent. */
export const PAGE = `<!doctype html>
<html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reisebot (Demo)</title>
<style>body{font-family:system-ui;max-width:36rem;margin:0 auto;padding:1rem}
p{white-space:pre-wrap;padding:.5rem .75rem;border-radius:.5rem;background:#8882}p.me{background:#36c3}
form{display:flex;gap:.5rem}input{flex:1;font:inherit;padding:.5rem}button{font:inherit}</style>
<h1>Reisebot</h1><small>Demo mit erfundenen Daten. Keine Anmeldung, keine Zahlung.</small>
<div id="log"></div><form id="f"><input id="m" maxlength="500" autocomplete="off" required><button>Senden</button></form>
<script>
let sessionId;
const add=(t,c)=>{const p=document.createElement("p");p.textContent=t;p.className=c;log.appendChild(p);p.scrollIntoView()};
f.onsubmit=async e=>{e.preventDefault();const message=m.value.trim();if(!message)return;m.value="";add(message,"me");
try{const r=await fetch("chat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId,message})});
const d=await r.json();if(!r.ok)throw new Error(d.error);sessionId=d.sessionId;add(d.reply,"")}catch(err){add("Fehler: "+err.message,"")}};
</script></html>`;
