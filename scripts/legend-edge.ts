/**
 * The two pointer probes at the legend card's right edge: a press in the last column
 * beside the card, which is empty map space, and a press on the card itself, which is
 * chrome. Both resolve through the click seam so the checks share one fixture.
 */
import { pressAt, resolveClick, type Click, type Press, type Resolution } from "../src/click.ts";
import type { Painting } from "../src/render.ts";

export interface LegendEdgeProbe {
  /** The panel's last column, one right of the card. */
  lastColumn: number;
  besidePress: Press;
  besideClick: Resolution;
  cardPress: Press;
  cardClick: Resolution;
}

export function legendEdgeProbe(painting: Painting, previous: Click | undefined, at: number): LegendEdgeProbe {
  const card = painting.legend;
  if (!card) throw new Error("painting has no legend card");
  const lastColumn = painting.options.width - 1;
  const besidePress = pressAt(painting, lastColumn, card.y + 1);
  const besideClick = resolveClick(besidePress, previous, at);
  const cardPress = pressAt(painting, card.x + 2, card.y + 1);
  const cardClick = resolveClick(cardPress, previous, at);
  return { lastColumn, besidePress, besideClick, cardPress, cardClick };
}

/** What the click seam gets wrong at the legend card's right edge. */
export function legendEdgeProblems(probe: LegendEdgeProbe): string[] {
  const problems: string[] = [];
  if (probe.besidePress.chrome === true || probe.besidePress.id !== undefined) {
    problems.push(`the last column beside the legend is chrome (${JSON.stringify(probe.besidePress)})`);
  }
  if (probe.besideClick.clear !== true || probe.besideClick.select !== undefined || probe.besideClick.open !== undefined) {
    problems.push(`a press beside the legend does not clear the selection (${JSON.stringify(probe.besideClick)})`);
  }
  if (probe.cardPress.chrome !== true || probe.cardPress.id !== undefined) {
    problems.push("a press on the real legend card is not chrome");
  }
  if (probe.cardClick.select !== undefined || probe.cardClick.open !== undefined || probe.cardClick.clear === true) {
    problems.push("a press on the real legend card changed the selection or opened");
  }
  return problems;
}
