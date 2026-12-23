import type { Ticket } from "../src/layout.ts";

/**
 * A map shaped like the real ones: a root card, a hub that feeds a fan, a dependency that
 * skips a column, and a name long enough to wrap. Shared by the painting and panel checks
 * so both exercise the same picture.
 */
export const paintingFixture: Ticket[] = [
  { id: "gh:100", title: "Map of the new shell", type: "map", status: "open", blockedBy: [] },
  { id: "gh:101", title: "Inventory of the current shell", type: "research", status: "open", blockedBy: [] },
  { id: "gh:102", title: "Tokens for two themes", type: "grilling", status: "open", blockedBy: ["gh:101"] },
  { id: "gh:103", title: "One shell for every page", type: "task", status: "open", blockedBy: ["gh:101"] },
  { id: "gh:104", title: "Discussion of the third screen", type: "grilling", status: "open", blockedBy: ["gh:102"] },
  { id: "gh:105", title: "Discussion of the fourth screen", type: "grilling", status: "open", blockedBy: ["gh:102"] },
  { id: "gh:106", title: "Discussion of the fifth screen", type: "grilling", status: "open", blockedBy: ["gh:102"] },
  { id: "gh:107", title: "Implementation of the third screen", type: "task", status: "open", blockedBy: ["gh:103", "gh:104"] },
  { id: "gh:108", title: "Implementation of the fourth screen", type: "task", status: "open", blockedBy: ["gh:103", "gh:105"] },
  { id: "gh:109", title: "Implementation of the fifth screen", type: "task", status: "open", blockedBy: ["gh:103", "gh:106"] },
  { id: "gh:110", title: "A name long enough that one line cannot hold it anywhere", type: "task", status: "open", blockedBy: ["gh:107"] },
  { id: "gh:111", title: "Cleanup", type: "task", status: "open", blockedBy: ["gh:108", "gh:109"] },
];
