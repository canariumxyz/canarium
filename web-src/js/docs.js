import { $, $$, api, boot, txStrip } from "./common.js";
boot();
(async () => {
  const s = await api("/api/status");
  const c = s.contracts;
  const rows = [["Cover", c.Cover.address, c.Cover.gasUsed], ["Lifeboat", c.Lifeboat.address, c.Lifeboat.gasUsed], ...Object.entries(c.canaries).map(([k, v]) => [`Canary ${k}`, v.address, v.gasUsed]), ["USDG (real token, read on the fork)", c.usdg.address, null], ["P-256 verify precompile", c.p256Verifier, null]];
  $("[data-docs-contracts]").innerHTML = `<tr><th>Contract</th><th>Address (fork)</th><th>Deploy gas</th></tr>` + rows.map(([n, a, g]) => `<tr><td>${n}</td><td class="mono">${a}</td><td class="mono">${g ? g.toLocaleString("en-US") : "-"}</td></tr>`).join("");
})().catch(() => {});
api("/api/fork-run").then((r) => txStrip($("[data-txstrip]"), r)).catch(() => {});
// outline: mark the section in view
const links = $$(".doc-toc a");
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) links.forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id)); }), { rootMargin: "-30% 0px -60% 0px" });
$$(".doc-body section").forEach((s) => io.observe(s));
