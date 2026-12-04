import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { roleLabel } from '../components/TrainerPanel';
import { estimatedMinutes, getSlide } from './deck';
import { ISMS_DECK } from './decks/isms';
import { buildTurnPrompt } from './trainer-prompt';

/** What the 3 December retest of build 2475b9f sent back. */

describe('a question never moves the deck (N1)', () => {
  const chat = readFileSync('src/app/api/chat/route.ts', 'utf8');

  it('is answered on the slide it was asked on', () => {
    // The slide a question is about is still found, for its material, and never moved to.
    assert.equal((chat.match(/coercedNav = /g) ?? []).length, 1);
    assert.match(chat, /coercedNav = clamped === slideId \? null : clamped;/);
    assert.doesNotMatch(chat, /The trainee asked to move, so the deck was advanced/);
  });

  it("gives the answer the material of the slide it is about", () => {
    const answer = (aboutSlide?: ReturnType<typeof getSlide>) =>
      buildTurnPrompt({
        deck: ISMS_DECK,
        kind: 'answer',
        slide: getSlide(ISMS_DECK, 3)!,
        history: [],
        question: 'How do I report a phishing email?',
        coveredSlideIds: [1, 2, 3],
        ...(aboutSlide ? { aboutSlide } : {}),
      });
    const other = getSlide(ISMS_DECK, 5)!;
    assert.match(answer(other), /THE SLIDE THIS QUESTION IS ABOUT\nThis is slide 5/);
    assert.doesNotMatch(answer(), /THE SLIDE THIS QUESTION IS ABOUT/);
    assert.doesNotMatch(answer(getSlide(ISMS_DECK, 3)), /THE SLIDE THIS QUESTION IS ABOUT/);
  });

  it('moves on only where the screen would allow it', () => {
    const coerce = chat.slice(chat.indexOf("kind === 'answer' && isNavigationOnly(question)"));
    assert.match(coerce.slice(0, 900), /mayMoveTo\(slideIds, coveredSlideIds,/);
  });
});

describe('carrying on with a slide a question stopped (item 10)', () => {
  const slide = getSlide(ISMS_DECK, 2)!;
  const narrate = (carryOnFrom?: string) =>
    buildTurnPrompt({
      deck: ISMS_DECK,
      kind: 'narrate',
      slide,
      history: [],
      coveredSlideIds: [1],
      ...(carryOnFrom ? { carryOnFrom } : {}),
    });

  it('tells the trainer what was heard and asks for the rest', () => {
    const prompt = narrate('The slide lists six threats. The first is phishing.');
    assert.match(prompt, /WHAT YOU HAD ALREADY SAID OF THIS SLIDE/);
    assert.match(prompt, /The slide lists six threats\. The first is phishing\./);
    assert.match(prompt, /Do not start the slide again/);
    assert.doesNotMatch(prompt, /Teach this slide now/);
  });

  it('leaves an ordinary narration as it was', () => {
    assert.doesNotMatch(narrate(), /WHAT YOU HAD ALREADY SAID/);
    assert.match(narrate(), /Teach this slide now/);
  });

  it('is remembered when a narration is held, sent when it is written again, and forgotten', () => {
    const session = readFileSync('src/hooks/useTrainingSession.ts', 'utf8');
    const hold = session.slice(session.indexOf('const cancelCurrentTurn = useCallback('));
    assert.match(hold.slice(0, 1500), /heardRef\.current\.set\(narration\.slideId/);
    assert.match(session, /\.\.\.\(soFar \? \{ soFar \} : \{\}\)/);
    assert.match(session, /!heardRef\.current\.has\(targetSlide\)/);
    assert.match(session, /if \(kind === 'narrate'\) heardRef\.current\.delete\(taughtSlide\);/);
    // Asked for from the top, by the button or in words.
    assert.equal((session.match(/heardRef\.current\.delete\(teachingRef\.current\);/g) ?? []).length, 2);
  });

  it('is never counted as the start of another session', () => {
    const chat = readFileSync('src/app/api/chat/route.ts', 'utf8');
    assert.match(chat, /kind === 'narrate' && coveredSlideIds\.length === 0 && !soFar/);
  });
});

describe('small things the retest noticed', () => {
  it("labels the trainer by the deck's own role", () => {
    assert.equal(roleLabel('an information security trainer'), 'Information security trainer');
    assert.equal(roleLabel('a data centre trainer'), 'Data centre trainer');
    assert.equal(roleLabel(''), 'Trainer');
    const panel = readFileSync('src/components/TrainerPanel.tsx', 'utf8');
    assert.doesNotMatch(panel, />Information security trainer</);
  });

  it('gives the opening slide the real length of the session', () => {
    const opening = buildTurnPrompt({
      deck: ISMS_DECK,
      kind: 'narrate',
      slide: getSlide(ISMS_DECK, 1)!,
      history: [],
      coveredSlideIds: [],
    });
    assert.ok(opening.includes(`about ${estimatedMinutes(ISMS_DECK)} minutes`));
    assert.match(opening, /never call it an hour/);
  });
});
