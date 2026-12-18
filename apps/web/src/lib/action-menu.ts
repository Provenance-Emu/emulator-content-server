/**
 * Whether a click on a menu's trigger found the menu open, so the click should close it.
 *
 * A pointer press on the trigger light-dismisses an open `popover="auto"` menu before the click
 * arrives, so by click time the menu already reads as closed. A pointer click (`detail` above 0)
 * therefore goes by the state when the press began; a keyboard click (`detail` 0) has no press
 * and goes by the state now.
 */
export function menuWasOpen(clickDetail: number, openAtPress: boolean, openNow: boolean): boolean {
  return openNow || (clickDetail > 0 && openAtPress);
}
