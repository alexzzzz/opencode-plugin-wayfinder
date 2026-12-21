/**
 * Checks the click state machine without a terminal:
 * - one release selects the block under it and records the click;
 * - the bubbled duplicate of that release keeps the record, which is the bug that made a
 *   double click select twice and open nothing;
 * - a second click on the same block inside the window opens it;
 * - a second click after the window, on another block, or after a pan does not.
 */

import { DOUBLE_CLICK_MS, pressAt, resolveClick, type Click, type Press } from "../src/click.ts";
import { paintMap } from "../src/render.ts";
import type { Ticket } from "../src/layout.ts";

let failures = 0;
const check = (label: string, ok: boolean) => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const press = (id?: string, moved = false): Press => ({ x: 10, y: 4, id, moved });

// A click on a block selects it and remembers it.
const first = resolveClick(press("t3"), undefined, 1000);
check(`a click selects its block (got ${first.select})`, first.select === "t3");
check(`a click is remembered (got ${first.last?.id} at ${first.last?.at})`, first.last?.id === "t3" && first.last.at === 1000);
check("a click opens nothing", first.open === undefined);

// The same release arrives again as the event bubbles out of the spacer line: it must not
// clear the record, or the next click looks like a first click.
const duplicate = resolveClick(undefined, first.last, 1000);
check(`the bubbled duplicate keeps the record (got ${duplicate.last?.id ?? "none"})`, duplicate.last?.id === "t3");
check("the bubbled duplicate selects and opens nothing", duplicate.select === undefined && duplicate.open === undefined);

// A second click on the same block inside the window opens it.
const second = resolveClick(press("t3"), resolveClick(undefined, first.last, 1100).last, 1200);
check(`the second click opens the block (got ${second.open})`, second.open === "t3");
check("the second click also keeps the selection", second.select === "t3");
check("the pair is spent after it opens", second.last === undefined);

// A slow second click is a fresh first click.
const slow = resolveClick(press("t3"), first.last, 1000 + DOUBLE_CLICK_MS + 1);
check(`a click after the window only selects (got open ${slow.open ?? "none"})`, slow.open === undefined && slow.select === "t3");

// A click on another block does not open the first.
const other = resolveClick(press("t4"), first.last, 1100);
check(`a click on another block opens nothing (got ${other.open ?? "none"})`, other.open === undefined && other.select === "t4");

// A drag and a click on empty space both break the pair. A click on empty space also takes
// the selection away, while a pan leaves it alone: the map moved, the choice did not.
const afterDrag = resolveClick(press("t3", true), first.last, 1100);
check("a press that travelled selects nothing", afterDrag.select === undefined && afterDrag.last === undefined);
check("a press that travelled keeps the selection", afterDrag.clear !== true);
const afterEmpty = resolveClick(press(undefined), first.last, 1100);
check("a click on empty space selects nothing", afterEmpty.select === undefined && afterEmpty.last === undefined);
check(`a click on empty space clears the selection (got ${afterEmpty.clear === true ? "clear" : "keep"})`, afterEmpty.clear === true);
const emptyDuplicate = resolveClick(undefined, afterDrag.last, 1100);
check("the duplicate of a pan keeps nothing", emptyDuplicate.last === undefined);
check("the duplicate of a pan does not clear the selection", emptyDuplicate.clear !== true);

// A triple click: the third release after an open starts over instead of opening twice.
const third = resolveClick(press("t3"), second.last, 1300);
check(`a third click selects again (got ${third.select}, open ${third.open ?? "none"})`, third.select === "t3" && third.open === undefined);

// The whole sequence with the duplicate after every release, as the panel sees it.
let last: Click | undefined;
const releases: Press[] = [press("t9"), press("t9"), press("t9", true)];
const outcomes: Array<string | undefined> = [];
for (const release of releases) {
  const resolved = resolveClick(release, last, 2000);
  last = resolved.last;
  outcomes.push(resolved.open);
  last = resolveClick(undefined, last, 2000).last;
}
check(`duplicates do not break a real double click (got ${outcomes.map((id) => id ?? "-").join(", ")})`, outcomes[0] === undefined && outcomes[1] === "t9" && outcomes[2] === undefined);

// At the panel edge the legend card is chrome, but the last column beside it is empty map
// space: a press there clears the selection, while a press on the card keeps it and opens
// nothing.
const edgeTickets: Ticket[] = [{ id: "t1", title: "Ready", type: "task", status: "open", blockedBy: [] }];
const edgeView = { width: 40, height: 24, title: "click check", selected: "t1", zoom: 1 };
const edgePainting = paintMap(edgeTickets, edgeView);
const edgeCard = edgePainting.legend;
check("the click fixture has a legend card", edgeCard !== undefined);
if (edgeCard) {
  const lastPress = pressAt(edgePainting, edgeView.width - 1, edgeCard.y + 1);
  const lastClick = resolveClick(lastPress, first.last, 1500);
  check(
    "the last column beside the legend is not chrome",
    lastPress.chrome !== true && lastPress.id === undefined,
  );
  check(
    `a press and release on the last column beside the legend clears the selection (got ${lastClick.clear === true ? "clear" : "keep"})`,
    lastClick.clear === true && lastClick.select === undefined && lastClick.open === undefined,
  );
  const cardPress = pressAt(edgePainting, edgeCard.x + 2, edgeCard.y + 1);
  const cardClick = resolveClick(cardPress, first.last, 1500);
  check(
    "a press on the real legend card is chrome",
    cardPress.chrome === true && cardPress.id === undefined,
  );
  check(
    "a press on the real legend card selects nothing, clears nothing and opens nothing",
    cardClick.select === undefined && cardClick.open === undefined && cardClick.clear !== true,
  );
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
