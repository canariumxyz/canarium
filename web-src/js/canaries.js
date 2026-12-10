import { $, api, boot, fmt, poll, copy, CURVES } from "./common.js";
boot();
const CLAIM = {
  secp256k1: ["claim(sig, payTo, lifeboatId)", "ecrecover(keccak256(\"canarium-claim\" ++ chainid ++ canary ++ msg.sender), sig) must equal the NUMS address. The message includes the sender, so a signature copied out of the mempool fails for anyone else."],
  bn254: ["commit(h) then reveal(k, payTo, lifeboatId)", "ecMul(G1, k) through precompile 0x07 must equal the NUMS point. k itself is the proof, so you first commit keccak256(k, you) and reveal at least 60 seconds later. Someone who copies k from your reveal has no commitment old enough."],
  p256: ["claim(r, s, payTo, lifeboatId)", "The P-256 verify precompile at 0x100 (RIP-7212, live on Robinhood Chain: probed at mainnet block 133,272,850) must accept (r, s) for sha256 of the claim message, bound to the sender like secp256k1."],
};
let built = false;
async function render() {
  const live = await api("/api/live");
  const root = $("[data-canaries]");
  if (!built) {
    root.innerHTML = `<div class="board">${live.canaries.map((c) => `
      <article class="crow" data-curve="${c.curve}" style="grid-template-columns:1fr 1.6fr">
        <div class="cname"><figure class="can-crop" aria-hidden="true"><img src="/img/crop-${c.curve}-lg.webp" width="560" height="560" alt="" loading="lazy"></figure><span class="state"><i></i><span data-st></span></span><h2 style="font-size:44px">${CURVES[c.curve].label}</h2><p class="used">${CURVES[c.curve].used}</p>
          <div class="kv" style="margin-top:18px"><span class="k">Bounty</span><span class="v"><span data-b></span> <small>ETH, fork</small></span></div>
          <div class="kv"><span class="k">Alive since</span><span class="v mono" style="font-size:18px" data-since></span><span class="s" data-age></span></div>
          <div class="kv"><span class="k">Cover pool</span><span class="s" data-pool></span></div></div>
        <div style="display:grid;gap:14px">
          <div class="kv"><span class="k">Seed and counter</span><span class="mono" style="font-size:15px">"${c.seed}", counter 0</span></div>
          <div class="kv"><span class="k">NUMS point</span><span class="pt">x ${c.point.x}<br>y ${c.point.y}${c.numsAddress ? `<br>address ${c.numsAddress}` : ""}</span></div>
          <div class="kv"><span class="k">Reproduce the key</span><div class="cmd"><code>node scripts/nums.mjs --check</code><button type="button" data-copy="node scripts/nums.mjs --check">copy</button></div><span class="s">or forge test --match-contract Nums (recomputes it on chain with modexp)</span></div>
          <div class="kv"><span class="k">How it dies: <span class="mono">${CLAIM[c.curve][0]}</span></span><p style="color:var(--ink2)">${CLAIM[c.curve][1]}</p></div>
          <p class="addr">canary contract <a href="/status#contracts">${c.address}</a> (fork)</p>
        </div>
      </article>`).join("")}</div>`;
    root.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => copy(b, b.dataset.copy)));
    built = true;
  }
  for (const c of live.canaries) {
    const r = root.querySelector(`[data-curve="${c.curve}"]`);
    r.classList.toggle("dead", !c.alive);
    r.querySelector("[data-st]").textContent = c.alive ? "alive" : "dead";
    r.querySelector("[data-b]").textContent = fmt.eth(c.bountyEth);
    r.querySelector("[data-since]").textContent = fmt.utc(c.aliveSince);
    r.querySelector("[data-age]").textContent = c.alive ? `alive for ${fmt.age(Date.now() / 1000 - c.aliveSince)}` : `died ${fmt.utc(c.diedAt)}`;
    r.querySelector("[data-pool]").textContent = `${fmt.usd(c.cover.assetsUsdg, 0)} USDG held, ${fmt.usd(c.cover.reservedUsdg, 0)} promised, ${(c.cover.rateNowBps / 100).toFixed(2)}% a year now`;
  }
}
poll(render, 8000);
