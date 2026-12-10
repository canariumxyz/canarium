// web-src -> web: pages get their partials (<!--#nav-->, <!--#foot-->, <!--#head title="..." desc="..."-->), JS entries are
// bundled by esbuild (three.js only inside the lazily imported hero chunk), CSS is copied, the tests table is parsed
// from the saved forge output. `node scripts/build-web.mjs`
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const SRC = "web-src", OUT = "web";
const brand = JSON.parse(fs.readFileSync("brand.json", "utf8"));
const part = (n) => fs.readFileSync(path.join(SRC, "partials", n + ".html"), "utf8");
const version = Date.now().toString(36);

for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith(".html"))) {
  let html = fs.readFileSync(path.join(SRC, f), "utf8");
  html = html.replace(/<!--#head title="([^"]*)" desc="([^"]*)"(?: page="([^"]*)")?-->/, (_, title, desc, page) =>
    part("head").replaceAll("{{title}}", title).replaceAll("{{desc}}", desc).replaceAll("{{page}}", page || "").replaceAll("{{v}}", version));
  html = html.replace("<!--#nav-->", part("nav") + (["index.html", "admin.html"].includes(f) ? "" : part("strip"))).replace("<!--#foot-->", part("foot")).replaceAll("{{v}}", version);
  html = html.replaceAll("{{x_url}}", "https://x.com/" + brand.x_handle.replace("@", "")).replaceAll("{{gh_url}}", "https://" + brand.github);
  if (/[–—]/.test(html)) throw new Error(`${f}: em/en dash found`);
  // inline the stylesheet: one request less before first paint, and the page carries its own rules
  html = html.replace(/<link rel="stylesheet" href="\/assets\/site\.css\?v=[^"]*">/, () => `<style>${fs.readFileSync(path.join(SRC, "css", "site.css"), "utf8")}</style>`);
  fs.writeFileSync(path.join(OUT, f), html);
}
fs.mkdirSync(path.join(OUT, "assets"), { recursive: true });

// tests table for /security, parsed from the saved forge output (docs/test-output-forge.txt)
{
  const txt = fs.readFileSync("docs/test-output-forge.txt", "utf8");
  const tests = [];
  let suite = "";
  for (const line of txt.split(/\r?\n/)) {
    const m = /^Ran \d+ tests? for test\/([\w.]+):(\w+)/.exec(line);
    if (m) { suite = m[1]; continue; }
    const t = /^\[(PASS|FAIL)[^\]]*\]\s+(\w+)(?:\(([^)]*)\))?\s*(?:\((.*)\))?/.exec(line.trim());
    if (t && suite) tests.push({ suite, status: t[1], name: t[2], detail: (t[4] || "").replace(/\s+/g, " ") });
  }
  const sum = /Ran (\d+) test suites.*?(\d+) tests passed, (\d+) failed/.exec(txt);
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  fs.writeFileSync(path.join(OUT, "data", "tests.json"), JSON.stringify({ summary: sum ? { suites: +sum[1], passed: +sum[2], failed: +sum[3] } : null, tests }, null, 1));
}

fs.copyFileSync(path.join(SRC, "css", "site.css"), path.join(OUT, "assets", "site.css"));
await build({
  entryPoints: ["home", "app", "canaries", "docs", "status", "admin", "security"].map((n) => path.join(SRC, "js", n + ".js")).filter(fs.existsSync),
  bundle: true, splitting: true, format: "esm", minify: true, target: "es2022", outdir: path.join(OUT, "assets"),
  chunkNames: "chunk-[hash]", entryNames: "[name]", legalComments: "none", logLevel: "warning",
});
console.log("built web/ (" + version + ")");
