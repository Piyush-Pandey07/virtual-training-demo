import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { roleLabel } from '../components/TrainerPanel';
import { estimatedMinutes, getSlide } from './deck';
import { ISMS_DECK } from './decks/isms';
import { normalise } from './knowledge';
import { buildFacilitatedTurnPrompt, buildTurnPrompt } from './trainer-prompt';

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

describe('what the 5 December retest of build 4902555 sent back', () => {
  it("leaves the facilitator's slide chips open, and the trainee's gated", () => {
    const rail = readFileSync('src/components/SlideRail.tsx', 'utf8');
    assert.match(rail, /const closed = gated && !mayMoveTo\(/);
    assert.match(rail, /gated = true,/);
    const run = readFileSync('src/app/sessions/[id]/run/FacilitatorScreen.tsx', 'utf8');
    assert.match(run, /<SlideRail[\s\S]*?gated=\{false\}/);
    const own = readFileSync('src/app/session/SessionScreen.tsx', 'utf8');
    assert.doesNotMatch(own, /gated=\{false\}/);
  });

  it('names a deck with no named owner by its title alone in the tab', () => {
    const page = readFileSync('src/app/session/page.tsx', 'utf8');
    assert.match(page, /owner\.toLowerCase\(\) !== 'your organisation'/);
  });

  it('tells every narration to retell examples as the organisation’s, not its own', () => {
    for (const carryOnFrom of [undefined, 'They heard this much.']) {
      const prompt = buildTurnPrompt({
        deck: ISMS_DECK,
        kind: 'narrate',
        slide: getSlide(ISMS_DECK, 2)!,
        history: [],
        coveredSlideIds: [1],
        ...(carryOnFrom ? { carryOnFrom } : {}),
      });
      assert.match(prompt, /never "our" or "we" for the organisation/);
    }
  });

  it('reads "centres" and "centers" as one word when matching a question', () => {
    assert.equal(normalise('How many data centres are there?'), normalise('How many data centers are there?'));
    assert.equal(normalise('a centre'), ' a center ');
    assert.equal(normalise('concentrated'), ' concentrated ');
  });
});

describe('a trainer-led explanation the facilitator stopped (5 December)', () => {
  const explain = (carryOnFrom?: string) =>
    buildFacilitatedTurnPrompt({
      deck: ISMS_DECK,
      slide: getSlide(ISMS_DECK, 4)!,
      history: [],
      turn: 'explain',
      attendees: ['Asha', 'Ravi'],
      ...(carryOnFrom ? { carryOnFrom } : {}),
    });

  it('carries on from what the room heard', () => {
    const prompt = explain('The room heard this much of slide four.');
    assert.match(prompt, /The room heard this much of slide four\./);
    assert.match(prompt, /Carry on explaining this slide from where you stopped/);
    assert.doesNotMatch(prompt, /handed over to you to explain this slide/);
  });

  it('leaves an ordinary explanation as it was', () => {
    assert.match(explain(), /handed over to you to explain this slide/);
    assert.doesNotMatch(explain(), /WHAT YOU HAD ALREADY SAID/);
  });

  it('is remembered when control is taken back, sent with Explain, and forgotten once heard', () => {
    const run = readFileSync('src/app/sessions/[id]/run/FacilitatorScreen.tsx', 'utf8');
    const back = run.slice(run.indexOf('const takeBack = useCallback('));
    assert.ok(back.indexOf('progress().heard') < back.indexOf('ttsRef.current.interrupt()'));
    assert.match(run, /\.\.\.\(soFar \? \{ soFar \} : \{\}\)/);
    assert.match(run, /if \(explaining && !explaining\.stopped\) heardRef\.current\.delete/);
    const chat = readFileSync('src/app/api/chat/route.ts', 'utf8');
    assert.match(chat, /facilitated!\.turn === 'explain' && soFar \? \{ carryOnFrom: soFar \}/);
  });
});
