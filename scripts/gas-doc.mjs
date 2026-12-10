// docs/gas.md from data/gas/forge-gas.json (execution gas measured in forge) and data/fork-run.json (full tx gas on the fork).
import fs from "node:fs";
const forge = JSON.parse(fs.readFileSync("data/gas/forge-gas.json", "utf8"));
const run = JSON.parse(fs.readFileSync("data/fork-run.json", "utf8"));
const n = (v) => v.toLocaleString("en-US");
let md = `# Gas per action\n\nTwo measurements. Neither is a mainnet number: nothing was deployed to mainnet.\n\n`;
md += `## 1. Execution gas in forge (contracts/test/Gas.t.sol)\n\nMeasured around the external call (no 21,000 base cost, no calldata cost). Source: \`data/gas/forge-gas.json\`.\n\n| Action | Gas |\n|---|---:|\n`;
for (const [k, v] of Object.entries(forge).sort()) md += `| ${k} | ${n(v)} |\n`;
md += `\n## 2. Whole transactions on the fork run (receipt gasUsed)\n\nLocal anvil fork of Robinhood Chain mainnet at block ${n(run.forkBlock)}, hardfork osaka, real USDG token contract. Includes the 21,000 base and calldata. Source: \`data/fork-run.json\` (${run.ranAt}).\n\n| # | Phase | Step | Gas |\n|---:|---|---|---:|\n`;
for (const s of run.steps) md += `| ${s.n} | ${s.phase} | ${s.title} | ${n(s.gasUsed)} |\n`;
md += `\nTotal gas of the fork run: ${n(run.totalGas)}.\n\nNotes\n- A lifeboat release carries a 67 x 32-byte WOTS+ signature plus a 6-node Merkle path (about 2.6 KB of calldata). On Robinhood Chain (an Arbitrum Orbit chain) the L1 data charge for that calldata comes on top of the L2 gas above.\n- The first deposit into a pool and the first purchase write fresh storage slots, so they cost more than later ones.\n`;
fs.writeFileSync("docs/gas.md", md);
console.log("docs/gas.md written");
