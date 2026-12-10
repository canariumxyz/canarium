// Ask Canarium panel (loaded on first open): one question at a time to /api/ask, the answer streams in as NDJSON lines.
// When the server is over a limit or offline it answers with the FAQ instead, and the panel shows that list.
import { $, $$ } from "./common.js";

const panel = $("#ask-panel");
const fab = $("[data-ask-open]");
const log = $("[data-ask-log]", panel);
const form = $("[data-ask-form]", panel);
const ta = $("#ask-q", panel);
const count = $("[data-ask-count]", panel);
let busy = false;

export function open(question) {
  panel.hidden = false;
  fab.setAttribute("aria-expanded", "true");
  fab.classList.add("open");
  if (question) send(question);
  else ta.focus();
}
function close() {
  panel.hidden = true;
  fab.setAttribute("aria-expanded", "false");
  fab.classList.remove("open");
  fab.focus();
}

function bubble(cls, text) {
  const el = document.createElement("div");
  el.className = "ask-msg " + cls;
  el.textContent = text;
  log.append(el);
  log.scrollTop = log.scrollHeight;
  return el;
}
function faqList(el, items) {
  const dl = document.createElement("dl");
  dl.className = "ask-faq";
  for (const f of items || []) {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = f.q;
    dd.textContent = f.a;
    dl.append(dt, dd);
  }
  el.append(dl);
}

async function send(q) {
  q = String(q).trim().slice(0, 600);
  if (!q || busy) return;
  busy = true;
  form.querySelector("button").disabled = true;
  bubble("q", q);
  const a = bubble("a pending", "");
  try {
    const r = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q }) });
    const type = r.headers.get("content-type") || "";
    if (type.includes("application/json")) {
      const j = await r.json();
      a.classList.remove("pending");
      if (!j.ok) { a.textContent = j.error || "Something went wrong."; a.classList.add("err"); return; }
      a.textContent = j.data.text;
      faqList(a, j.data.faq);
      return;
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "", text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line) continue;
        const o = JSON.parse(line);
        if (o.t) { text += o.t; a.textContent = text; a.classList.remove("pending"); log.scrollTop = log.scrollHeight; }
        if (o.error) { a.classList.remove("pending"); a.textContent = o.error; a.classList.add("err"); faqList(a, o.faq); }
      }
    }
    a.classList.remove("pending");
  } catch {
    a.classList.remove("pending");
    a.classList.add("err");
    a.textContent = "No answer: the connection dropped. The FAQ on the homepage has the basics.";
  } finally {
    busy = false;
    form.querySelector("button").disabled = false;
  }
}

form.addEventListener("submit", (e) => { e.preventDefault(); const q = ta.value; ta.value = ""; count.textContent = "0 / 600"; send(q); });
ta.addEventListener("input", () => { count.textContent = `${ta.value.length} / 600`; });
ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
$$("[data-ask-sugg] button", panel).forEach((b) => b.addEventListener("click", () => send(b.textContent)));
$("[data-ask-close]", panel).addEventListener("click", close);
panel.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
fab.addEventListener("click", () => (panel.hidden ? open() : close()));
