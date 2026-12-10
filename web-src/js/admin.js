// Log in once (session cookie), then save as often as needed with no password per change.
const $ = (s) => document.querySelector(s);
const post = (u, body) => fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const login = $("[data-login]");
const cfg = $("[data-cfg]");
async function load() {
  const s = await (await fetch("/api/admin/session")).json();
  login.hidden = s.data.loggedIn;
  cfg.hidden = !s.data.loggedIn;
  if (!s.data.configured) $("[data-login-msg]").textContent = "Admin is not configured on this server (ADMIN_HASH missing).";
  if (!s.data.loggedIn) return;
  const c = (await (await fetch("/api/config")).json()).data;
  for (const k of ["ca", "buyUrl", "chart", "x", "github"]) cfg.elements[k].value = c[k] || "";
  cfg.elements.buyLive.checked = !!c.flags?.buyLive;
  cfg.elements.holderPerk.checked = !!c.flags?.holderPerk;
}
login.addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await post("/api/admin/login", { password: $("#pw").value });
  $("[data-login-msg]").textContent = r.ok ? "" : r.error;
  if (r.ok) { $("#pw").value = ""; load(); }
});
cfg.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = cfg.elements;
  const r = await post("/api/admin/config", { ca: f.ca.value, buyUrl: f.buyUrl.value, chart: f.chart.value, x: f.x.value, github: f.github.value, flags: { buyLive: f.buyLive.checked, holderPerk: f.holderPerk.checked } });
  $("[data-cfg-msg]").textContent = r.ok ? "Saved. The site reads it live from /api/config." : r.error;
});
$("[data-logout]").addEventListener("click", async () => { await post("/api/admin/logout", {}); load(); });
load();
