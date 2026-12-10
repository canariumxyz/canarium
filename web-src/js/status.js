import { $, api, boot, fmt, poll, txStrip } from "./common.js";
boot();
async function render() {
  const s = await api("/api/status");
  const f = s.fork;
  $("[data-fork]").innerHTML = `<span>state <b class="${f.ok ? "ok-t" : "bad-t"}">${f.ok ? "up" : "down"}</b></span>`
    + `<span>chain id <b>${f.chainId ?? "-"}</b>, hardfork <b>${f.hardfork}</b></span>`
    + `<span>block <b>${f.block ? fmt.int(f.block) : "-"}</b>${f.timestamp ? `, ${fmt.utc(f.timestamp)}` : ""}</span>`
    + `<span>forked from mainnet block <b>${f.forkedFromMainnetBlock ? fmt.int(f.forkedFromMainnetBlock) : "-"}</b>, replayed <b>${f.replayedEntries ?? 0}</b> journal entries</span>`
    + `<span>fork age <b>${fmt.age(f.ageSec)}</b> (re-forks every 6 to 9 minutes; addresses stay)</span>`
    + `<span>server up <b>${fmt.age(s.server.uptimeSec)}</b></span>`;
  const c = s.contracts;
  const rows = [["Cover", c.Cover], ["Lifeboat", c.Lifeboat], ...Object.entries(c.canaries).map(([k, v]) => [`Canary ${k}`, v])];
  let html = `<tr><th>Name</th><th>Address</th><th>Deploy gas</th></tr>`;
  html += rows.map(([n, v]) => `<tr><td>${n}</td><td class="mono">${v.address}</td><td class="mono">${fmt.int(v.gasUsed)}</td></tr>`).join("");
  html += `<tr><td>USDG</td><td class="mono">${c.usdg.address}</td><td class="mono muted">real token</td></tr>`;
  if (s.forkRun) html += `<tr><td>DemoCanary (fork run only)</td><td class="mono">${s.forkRun.demo.DemoCanary}</td><td class="mono muted">demo</td></tr><tr><td>Demo Cover pool</td><td class="mono">${s.forkRun.demo.DemoCover}</td><td class="mono muted">demo</td></tr>`;
  $("[data-contracts]").innerHTML = html;
  mainnet(s.mainnet);
}
function mainnet(m) {
  if (!m) { $("[data-mainnet-sum]").textContent = "Mainnet read unavailable right now."; return; }
  const link = (a) => `<a class="mono" href="${m.explorer}/address/${a}" target="_blank" rel="noopener">${a}</a>`;
  const tx = (h) => `<a class="mono" href="${m.explorer}/tx/${h}" target="_blank" rel="noopener" title="${h}">${fmt.short(h)}</a>`;
  const rows = [["Cover", m.Cover], ["Lifeboat", m.Lifeboat], ...Object.entries(m.canaries).map(([k, v]) => [`Canary ${k}`, v])];
  $("[data-mainnet-sum]").textContent = `Deployed ${m.deployedAt.slice(0, 16).replace("T", " ")} UTC by ${fmt.short(m.deployer)}. Source verified on Blockscout. Canary state is read from mainnet every 30 s.`;
  $("[data-mainnet]").innerHTML = `<tr><th>Name</th><th>Address</th><th>Deploy tx</th><th>State</th></tr>`
    + rows.map(([n, v]) => {
      const st = v.alive === undefined ? "" : v.alive === null ? '<span class="muted">-</span>' : `<b class="${v.alive ? "ok-t" : "bad-t"}">${v.alive ? "alive" : "DEAD"}</b> <span class="muted">bounty ${fmt.eth(Number(v.bountyWei) / 1e18, 4)} ETH</span>`;
      return `<tr><td>${n}</td><td>${link(v.address)}</td><td>${tx(v.tx)}</td><td>${st}</td></tr>`;
    }).join("");
}
async function run() {
  const r = await api("/api/fork-run");
  if (!r) return;
  txStrip($("[data-txstrip]"), r);
  $("[data-run-sum]").textContent = `${r.steps.length} transactions, ${fmt.int(r.totalGas)} gas in total, ${r.refusals.length} refusals. Ran ${r.ranAt.replace("T", " ").slice(0, 16)} UTC on a fork of mainnet block ${fmt.int(r.forkBlock)}. Hashes are local to the fork and not on any explorer.`;
  $("[data-steps]").innerHTML = `<tr><th>#</th><th>Phase</th><th>Step</th><th>Gas</th><th>Tx (fork)</th></tr>`
    + r.steps.map((s) => `<tr><td class="mono">${s.n}</td><td class="mono ${s.phase === "death" ? "bad-t" : "muted"}">${s.phase}</td><td>${s.title}</td><td class="mono">${fmt.int(s.gasUsed)}</td><td class="mono" title="${s.tx}">${fmt.short(s.tx)}</td></tr>`).join("");
  $("[data-refusals]").innerHTML = `<tr><th>Attempt</th><th>Contract said</th></tr>` + r.refusals.map((x) => `<tr><td>${x.title}</td><td class="mono ok-t">${x.error}</td></tr>`).join("");
}
poll(render, 10000);
run();
