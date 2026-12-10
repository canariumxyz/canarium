import { $, boot, testBar } from "./common.js";
boot();
(async () => {
  const d = await (await fetch("/data/tests.json")).json();
  testBar($("[data-testbar]"), d);
  if (d.summary) $("[data-tests-sum]").textContent = `${d.summary.passed} passed, ${d.summary.failed} failed, ${d.summary.suites} suites. Output saved in docs/test-output-forge.txt; run it yourself with: cd contracts && forge test`;
  $("[data-tests]").innerHTML = `<tr><th>Suite</th><th>Test</th><th>Result</th><th>Gas / runs</th></tr>` + d.tests.map((t) => `<tr><td class="mono">${t.suite}</td><td class="mono">${t.name}</td><td class="${t.status === "PASS" ? "ok-t" : "bad-t"}">${t.status}</td><td class="mono muted">${t.detail}</td></tr>`).join("");
})();
