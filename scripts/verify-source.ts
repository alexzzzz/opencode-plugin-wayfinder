/**
 * End-to-end check without the TUI: reads the real map over `gh` and prints the
 * frames the panel would show. `bun scripts/verify-source.ts [directory]`.
 */

import { loadGithubMap } from "../src/source/github.ts";
import { frontierOf } from "../src/layout.ts";
import { renderDetail, renderOverview } from "../src/render.ts";

const cwd = process.argv[2] ?? process.cwd();
const { graph, gh } = await loadGithubMap(cwd);
const frontier = frontierOf(graph.tickets);
const selected = [...frontier][0] ?? graph.tickets[0]?.id ?? "";

console.log(`gh:        ${gh}`);
console.log(`map:       ${graph.id} ${graph.title}`);
console.log(`tickets:   ${graph.tickets.length}  frontier: ${[...frontier].join(", ") || "(none)"}`);
console.log(`decisions: ${graph.decisions.length}  fog: ${graph.fog.length}  out of scope: ${graph.outOfScope.length}`);
console.log(`warnings:  ${graph.warnings.join("; ") || "(none)"}`);

const options = { width: 113, height: 32, title: graph.title, selected };
console.log("\n=== overview ===");
console.log(renderOverview(graph.tickets, options));
console.log("\n=== detail ===");
console.log(renderDetail(graph.tickets, options));
console.log("\n=== detail panned down 6 ===");
console.log(renderDetail(graph.tickets, { ...options, panY: -6 }));
