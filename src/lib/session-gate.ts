/**
 * Which slides a one-to-one session may move to.
 *
 * Nobody may go past a slide the trainer has not finished: the first slide not yet taught
 * is as far as the deck goes, and everything before it can be revisited. Free of anything
 * but slide ids, so it can be tested without a browser.
 */

export const FINISH_SLIDE_FIRST = 'Please finish the current slide first.';
export const SLIDES_LEFT =
  'There are slides still to hear before the session can wrap up. To leave now, press Stop. Your progress is kept.';

/** The first slide not yet taught, or null once they all have been. */
export function firstUntaught(slideIds: readonly number[], covered: readonly number[]) {
  return slideIds.find((id) => !covered.includes(id)) ?? null;
}

/** Whether the session may move to this slide now. */
export function mayMoveTo(
  slideIds: readonly number[],
  covered: readonly number[],
  target: number,
): boolean {
  const frontier = firstUntaught(slideIds, covered);
  return frontier === null || covered.includes(target) || target <= frontier;
}

/** How long a silence after an answer lasts before the trainer carries on. */
export const CARRY_ON_MS = 8_000;
/** Longer where the answer ended by asking something, since that invites a reply. */
export const CARRY_ON_AFTER_QUESTION_MS = 20_000;

export function carryOnAfter(answer: string): number {
  return /[?؟]["'”’)\s]*$/.test(answer.trim()) ? CARRY_ON_AFTER_QUESTION_MS : CARRY_ON_MS;
}

/** A bare "no", which after the last slide means there is nothing more to ask. */
export function isBareNo(text: string): boolean {
  return /^(?:no|nope|nah|no thanks|no thank you|नहीं|जी नहीं|नाही)[\s.,!।]*$/iu.test(text.trim());
}

/** Whether a request to move on asked for the next slide by name, rather than "go on". */
export function namesNextSlide(text: string): boolean {
  return /\b(?:next|skip)\b|अगल|पुढ/iu.test(text);
}
