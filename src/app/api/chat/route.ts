/**
 * POST /api/chat
 *
 * Streams the trainer's next spoken turn as server sent events. Text arrives as
 * `text` deltas so the client can start speaking before generation finishes, and
 * a slide change arrives as a `nav` event, decided here before generation rather
 * than by the model. See src/lib/knowledge/index.ts for why.
 */

import { GoogleGenAI, type Content } from '@google/genai';

import {
  ANSWER_THINKING_BUDGET,
  GEMINI_ANSWER_MODEL,
  GEMINI_MODEL,
  NARRATE_THINKING_BUDGET,
  requireEnv,
} from '@/lib/config';
import { SourceLineFilter } from '@/lib/answer-source';
import { clampSlideId, getSlide, totalSlides } from '@/lib/deck';
import type { DeckRecord, DeckSlide } from '@/lib/deck-types';
import { DEFAULT_DECK_ID, loadDeck } from '@/lib/decks/registry';
import { classifyUtterance, isNavigationOnly } from '@/lib/intent';
import { bestSlideForQuestion } from '@/lib/knowledge';
import { mayMoveTo } from '@/lib/session-gate';
import { sessionLanguage } from '@/lib/language';
import { NumberGuard, isMeaning, notCoveredReply, restsOnNothing } from '@/lib/not-covered';
import { keepToScript } from '@/lib/script';
import {
  buildFacilitatedSystemInstruction,
  buildFacilitatedTurnPrompt,
  buildSystemInstruction,
  buildTurnPrompt,
  sanitiseForSpeech,
} from '@/lib/trainer-prompt';
import { checkFacilitated, parseFacilitated, type Room } from '@/lib/training/facilitation';
import { assessedLevel, groupLevel } from '@/lib/assessments/service';
import { listedOnDeck } from '@/lib/training/access';
import { trainingStore } from '@/lib/training/store';
import type { ChatEvent, ChatRequest, HistoryTurn, LearnerProfile, TurnKind } from '@/lib/types';
import { languageInfo, spokenBySarvam } from '@/lib/languages';
import { languagesFor, speaksAsFor } from '@/lib/voice/catalogue';

import { checkAssignedDeck } from '@/lib/auth/guard';
import { classifyThrown } from '@/lib/failures/classify';
import { failurePayload, failureResponse, type FailureContext } from '@/lib/failures/respond';
import { rateLimited } from '@/lib/limits/rate';
import { liveGlossary } from '@/lib/glossary/store';
import { profileForTrainer } from '@/lib/profiles/for-trainer';
import { mayStartSession } from '@/lib/usage/limits';
import { recordQuietly } from '@/lib/usage/store';
import { selectReferences } from '@/lib/white-papers/passages';
import { deckReferenceLibrary } from '@/lib/white-papers/store';

export const runtime = 'nodejs';
/** Streaming only makes sense uncached. */
export const dynamic = 'force-dynamic';
/**
 * Generation runs 3 to 8 seconds, and longer on the densest slides. Vercel's
 * default function timeout is 10 seconds, which would truncate a narration
 * mid-sentence, so this is raised to the Hobby plan ceiling. A stream cannot
 * outlive the function that produces it.
 */
export const maxDuration = 60;

const VALID_KINDS: TurnKind[] = ['narrate', 'answer', 'recap', 'quiz'];

/** Keeps the prompt bounded on a long session without losing the recent thread. */
const MAX_HISTORY_TURNS = 24;

function badRequest(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

function parseHistory(deck: DeckRecord, raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (turn): turn is HistoryTurn =>
        !!turn &&
        typeof turn === 'object' &&
        typeof (turn as HistoryTurn).text === 'string' &&
        ((turn as HistoryTurn).speaker === 'trainer' ||
          (turn as HistoryTurn).speaker === 'trainee'),
    )
    .map((turn) => ({
      speaker: turn.speaker,
      text: turn.text.slice(0, 4000),
      slideId: clampSlideId(deck, Number(turn.slideId)),
    }))
    .slice(-MAX_HISTORY_TURNS);
}

/** The learner profile comes from the browser, so it is bounded before use. */
function parseLearner(deck: DeckRecord, raw: unknown): LearnerProfile | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Partial<LearnerProfile>;
  const asked = Number(value.questionsAsked);
  return {
    questionsAsked: Number.isFinite(asked) ? Math.min(Math.max(Math.round(asked), 0), 999) : 0,
    curiousAbout: Array.isArray(value.curiousAbout)
      ? [...new Set(value.curiousAbout.map((id) => clampSlideId(deck, Number(id))))]
          .sort((a, b) => a - b)
          .slice(0, totalSlides(deck))
      : [],
    prefersSimpler: Boolean(value.prefersSimpler),
    prefersDepth: Boolean(value.prefersDepth),
    askedForStandard: Boolean(value.askedForStandard),
  };
}

export async function POST(request: Request) {
  let body: ChatRequest;
  try {
    body = (await request.json()) as ChatRequest;
  } catch {
    return badRequest('Request body must be JSON.');
  }

  // Checked here and not only on the session page, because this route narrates
  // whatever deck id its body names. A check on the page alone would protect
  // nothing: the browser could post another id and have the trainer read out a deck
  // the trainee was never assigned.
  //
  // A hand-over in a trainer-led session is allowed by the session instead: the person
  // asking runs it, it is for this deck, and it is not closed (AI-01).
  const facilitated = parseFacilitated(body.facilitated);
  const gate = facilitated
    ? await checkFacilitated(facilitated, body.deckId)
    : await checkAssignedDeck(body.deckId ?? DEFAULT_DECK_ID);
  if (!gate.ok) return gate.response;
  const room = 'room' in gate ? (gate as { room: Room }).room : null;

  // Before anything is billed. Every call here costs money upstream, and the session
  // cap counts sessions rather than calls, so this is what stops one account, or a
  // client stuck in a loop, from running up the bill. See src/lib/limits/rate.ts.
  //
  // Run alongside loading the deck rather than before it. Both are a round trip to
  // the database and neither needs the other, and this route is waited on before the
  // trainer says a word, so doing them one after the other would add to every turn.
  //
  // The learner's profile is the third, for the same reason. It is read for the person
  // the guard signed in, never from the body, and with PROFILES_ENABLED off it is not
  // read at all: see src/lib/profiles/for-trainer.ts.
  //
  // The glossary starts loading alongside all three. Almost always it is this server's
  // copy, read from Firestore at most once every five minutes, and it never fails: see
  // src/lib/glossary/store.ts.
  const glossaryLoad = liveGlossary();
  // The approved white papers attached to this deck (AI-46), alongside the rest for the
  // same reason. One read for a deck with none, which is nearly every deck, and it never
  // fails: a paper that cannot be read is one the trainer does without.
  const referenceLoad = deckReferenceLibrary(gate.person.orgId, body.deckId ?? DEFAULT_DECK_ID);
  // The assessed level (AI-37): the participant's own, or in a trainer-led session the
  // group's, the level most of the attendees are at. Null without an assessment, which
  // leaves the instruction exactly as it was. Started here with the rest: it was read on
  // its own further down, which put another round trip in front of every reply (D-21).
  const levelLoad = room
    ? groupLevel(gate.person.orgId, room.session).catch(() => null)
    : assessedLevel(gate.person.orgId, gate.person.id, body.deckId ?? DEFAULT_DECK_ID).catch(
        () => null,
      );
  const [limited, deck, profile, inTheRoom] = await Promise.all([
    rateLimited(gate.person, 'chat'),
    loadDeck(gate.person.orgId, body.deckId),
    // Never in a group: profile details are not spoken in front of others (AI-37).
    room ? Promise.resolve(null) : profileForTrainer(gate.person),
    // Being listed on a trainer-led session assigns the deck, so the check above lets a
    // participant through, and only the session page sent them home: posting here directly
    // still got an answer. The same question the page asks, with the same exception for
    // administrators, and as there a listing that cannot be read refuses nobody.
    room || gate.person.role === 'admin'
      ? Promise.resolve(false)
      : listedOnDeck(gate.person, body.deckId ?? DEFAULT_DECK_ID).catch(() => false),
  ]);
  if (limited) return limited;
  if (inTheRoom) {
    return Response.json(
      {
        error: 'You take this course in a trainer-led session, with your facilitator.',
        code: 'unavailable',
        retry: false,
      },
      { status: 403 },
    );
  }
  if (!deck) return badRequest('No such deck.');
  const glossary = await glossaryLoad;

  const kind = facilitated
    ? facilitated.turn === 'answer'
      ? 'answer'
      : 'narrate'
    : VALID_KINDS.includes(body.kind)
      ? body.kind
      : 'narrate';
  const slideId = clampSlideId(deck, Number(body.slideId));
  const slide = getSlide(deck, slideId);
  if (!slide) return badRequest(`slideId must be between 1 and ${totalSlides(deck)}.`);

  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 2000) : '';
  if (kind === 'answer' && !question) {
    return badRequest("A question is required when kind is 'answer'.");
  }

  const traineeName =
    typeof body.traineeName === 'string' ? body.traineeName.trim().slice(0, 80) : undefined;

  // Anything not offered to this person is English, which is what every session was
  // before there was a choice: a language still in testing, asked for by a customer's
  // trainee, falls back rather than being taught. The voice matters only where the
  // language's verbs agree with whoever is speaking.
  const requestedLanguage = sessionLanguage(body.language);
  const language = languagesFor(gate.person).some((offered) => offered.code === requestedLanguage)
    ? requestedLanguage
    : 'en';
  const speaksAs =
    languageInfo(language).register?.gendered || language === 'hi'
      ? speaksAsFor(body.voice, gate.person)
      : undefined;

  const coveredSlideIds = Array.isArray(body.coveredSlideIds)
    ? [...new Set(body.coveredSlideIds.map((id) => clampSlideId(deck, Number(id))))].sort(
        (a, b) => a - b,
      )
    : [];

  // What the trainee already heard of this slide before a question stopped it, sent when
  // the slide has to be written again rather than picked up from the same sentence. The
  // trainer then carries on from there instead of starting the slide from its first line
  // (item 10 of the 3 December retest). Only for a slide not yet taught, and bounded like
  // the history it comes beside.
  // The same for a trainer-led explanation the facilitator stopped part way (5 December).
  const carriesOn = room
    ? facilitated?.turn === 'explain'
    : kind === 'narrate' && !coveredSlideIds.includes(slideId);
  const soFar =
    carriesOn && typeof body.soFar === 'string' ? body.soFar.trim().slice(0, 4000) : '';

  // The start of a session: a narration with nothing covered yet. Checked here and
  // only here, because a cap that read two documents before every sentence would tax
  // the thing it protects -- and because stopping somebody halfway through a deck
  // costs them the session they were in and refuses spend that already happened.
  //
  // Somebody who abandons a session and starts again counts twice. That is right: it
  // is twice the spend.
  const startingASession = room
    ? room.session.status === 'scheduled'
    : kind === 'narrate' && coveredSlideIds.length === 0 && !soFar;
  if (startingASession) {
    const verdict = await mayStartSession(gate.person.orgId);
    if (!verdict.allowed) {
      // The customer's own monthly cap, worded for the person, and not something that
      // waiting a moment will change, so it is marked as not worth retrying.
      return Response.json(
        { error: verdict.reason, code: 'unavailable', retry: false },
        { status: 429 },
      );
    }
    recordQuietly(gate.person.orgId, { sessions: 1 });
  }
  if (room && startingASession) {
    // The first hand-over opens a trainer-led session, which is when it starts
    // counting, as the first narration does for a one-to-one session. Only once the cap
    // has allowed it: a refused session left open would unlock the post-session steps
    // with nothing taught.
    await trainingStore(gate.person.orgId)
      .updateSession(room.session.id, (current) =>
        current && current.status === 'scheduled' && !current.cancelledAt
          ? { ...current, status: 'open', openedAt: new Date().toISOString() }
          : current!,
      )
      .catch(() => undefined);
  }

  const failureContext: FailureContext = {
    route: '/api/chat',
    person: gate.person,
    deckId: deck.meta.id,
    language,
  };

  let apiKey: string;
  try {
    apiKey = requireEnv('GEMINI_API_KEY');
  } catch (error) {
    return failureResponse(classifyThrown('gemini', error), failureContext);
  }

  const ai = new GoogleGenAI({ apiKey });

  /**
   * A navigation request is not a question.
   *
   * If one reaches the answer path, asking the model to "answer" it produces an
   * acknowledgement ("right, let's move on") and no teaching, and no amount of
   * instruction in the tool response overcomes the answer-turn framing already in
   * the conversation. So the turn is coerced here instead: work out where they
   * wanted to go, tell the client to move, and narrate that slide properly.
   */
  let effectiveKind = kind;
  let effectiveSlide = slide;
  let coercedNav: number | null = null;

  // In a trainer-led session the facilitator moves the deck, never the trainer.
  if (room) {
    // Nothing to coerce.
  } else if (kind === 'answer' && isNavigationOnly(question)) {
    const goingBack = classifyUtterance(question) === 'back';
    const target = slideId + (goingBack ? -1 : 1);
    const slideIds = deck.slides.map((entry) => entry.id);

    if (target > totalSlides(deck) || classifyUtterance(question) === 'finish') {
      // They asked to move on from the last slide, or to finish, so close the session.
      effectiveKind = 'recap';
    } else if (mayMoveTo(slideIds, coveredSlideIds, clampSlideId(deck, target))) {
      const clamped = clampSlideId(deck, target);
      effectiveKind = 'narrate';
      effectiveSlide = getSlide(deck, clamped) ?? slide;
      coercedNav = clamped === slideId ? null : clamped;
    }
    // Anything else would skip a slide not yet taught, which the screen refuses too
    // ("Please finish the current slide first"), so it is answered where it was asked.
  }
  // A question is answered on the slide it was asked on. It used to move the deck to the
  // slide whose topics matched it best, forwards or back, and that let a question skip
  // ahead past slides not yet taught, left the slide it landed on untaught, and made the
  // slide that was interrupted start again from its first line (N1 of the 3 December
  // retest). That slide is still found, and its material goes to the answer beside the
  // material of the slide on screen: without it, a question in Hindi about reporting a
  // phishing email was answered as not covered, in two of three tries.
  const aboutSlide =
    !room && effectiveKind === 'answer' && question
      ? getSlide(deck, bestSlideForQuestion(deck, question, slideId)?.slideId ?? slideId)
      : undefined;

  const history = parseHistory(deck, body.history);
  const learner = parseLearner(deck, body.learner);

  /** Builds a single-message conversation for one turn against one slide. */
  const turnFor = (turnKind: TurnKind, turnSlide: DeckSlide): Content[] => [
    {
      role: 'user',
      parts: [
        {
          text: buildTurnPrompt({
            deck,
            kind: turnKind,
            slide: turnSlide,
            history,
            question: turnKind === 'answer' ? question : undefined,
            ...(turnKind === 'narrate' && soFar && turnSlide.id === slideId
              ? { carryOnFrom: soFar }
              : {}),
            ...(turnKind === 'answer' && aboutSlide && aboutSlide.id !== turnSlide.id
              ? { aboutSlide }
              : {}),
            glossary,
            coveredSlideIds,
            learner,
            language,
          }),
        },
      ],
    },
  ];

  const contents: Content[] = room
    ? [
        {
          role: 'user',
          parts: [
            {
              text: buildFacilitatedTurnPrompt({
                deck,
                slide: effectiveSlide,
                history,
                turn: facilitated!.turn,
                question: facilitated!.turn === 'answer' ? question : undefined,
                ...(facilitated!.turn === 'explain' && soFar ? { carryOnFrom: soFar } : {}),
                askedBy: room.askedBy,
                attendees: room.attendees,
                language,
                glossary,
              }),
            },
          ],
        },
      ]
    : turnFor(effectiveKind, effectiveSlide);

  const level = await levelLoad;

  // The few passages of the attached, approved white papers that bear on this slide and
  // this question, capped at about fifteen hundred characters (AI-46). None when nothing
  // matches or nothing is attached, which leaves the instruction exactly as it was.
  const selected = selectReferences(await referenceLoad, {
    slide: effectiveSlide,
    question: question || undefined,
  });
  const references = selected.length > 0 ? selected : undefined;

  // Built before the stream, so nothing inside it handles the profile. Without passages
  // the one-to-one call is written exactly as it was before there were white papers, so
  // the prompt it builds, which the profile tests pin, plainly cannot have moved.
  const systemInstruction = room
    ? buildFacilitatedSystemInstruction(
        deck,
        { attendees: room.attendees, ...(level ? { level } : {}) },
        { language, speaksAs },
        references,
      )
    : references
      ? buildSystemInstruction(
          deck,
          traineeName,
          { language, speaksAs },
          profile,
          level,
          references,
        )
      : buildSystemInstruction(deck, traineeName, { language, speaksAs }, profile, level);

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: ChatEvent) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };

      let spoken = '';

      // Sent before generation starts, so the deck moves as the trainer begins
      // speaking rather than after the whole reply has arrived.
      if (coercedNav !== null) {
        send({
          type: 'nav',
          slideId: coercedNav,
          reason:
            coercedNav < slideId
              ? 'The trainee asked to go back, so the deck went back a slide.'
              : 'The trainee asked to move on, so the deck went on a slide.',
        });
      }

      const model = effectiveKind === 'answer' ? GEMINI_ANSWER_MODEL() : GEMINI_MODEL();

      const config = {
        systemInstruction,
        /**
         * Narration is fully briefed, so variation buys nothing and costs length
         * discipline.
         *
         * Answers are back at 0.75, where they started. They were moved to 0.6 on the
         * theory that the warmth was costing length discipline, and a controlled test
         * disproved it: one fixed prompt sampled eight times gave a mean of 81 words at
         * 0.6 and 82 at 0.3, with standard deviations of 6 and 5. Halving the
         * temperature moved the mean by one word. Length is decided by how many things
         * the prompt asks for, not by how the next token is sampled, so the setting
         * goes back to the value chosen for the reason that still holds: a question is
         * open-ended and the reply should not sound rehearsed.
         */
        temperature: effectiveKind === 'narrate' ? 0.55 : 0.75,
        /**
         * A runaway guard, and nothing else.
         *
         * Sizing this to the word budget was tried and is a trap. At 900 tokens every
         * one of ten measured replies was severed mid-sentence, and the harness scored
         * that run as its best ever: mean 38 words, nothing over its ceiling. A token
         * cap cannot make a model choose to be brief, only cut it off, and the trainee
         * hears the trainer stop mid-word because the stream is spoken as it arrives.
         *
         * Raised from 2400 because this counts thinking tokens as well as spoken ones,
         * and one reply in thirty was still being cut off at that figure. The largest
         * legitimate reply is a five sentence answer at about 170 tokens, so this is
         * headroom of more than twentyfold: it can only bite something already broken.
         */
        maxOutputTokens: 4000,
        /**
         * Thinking is silence. See NARRATE_THINKING_BUDGET for the measurements.
         *
         * Set explicitly rather than left out. Omitting `thinkingConfig` is not the
         * same as setting it: the default lets the model think as much as it likes,
         * which measured at ten seconds before the first spoken word.
         */
        thinkingConfig: {
          thinkingBudget:
            effectiveKind === 'answer' ? ANSWER_THINKING_BUDGET() : NARRATE_THINKING_BUDGET(),
        },
        abortSignal: request.signal,
      };

      try {
        const result = await ai.models.generateContentStream({
          model,
          contents,
          config,
        });

        // Reported on the last chunk of the stream rather than up front, so it is read
        // as the stream is consumed and kept for after it finishes.
        let inputTokens = 0;
        let outputTokens = 0;

        // An answer opens by naming what it rests on, which is never spoken (D-17).
        const titles = deck.slides.map((entry) => entry.title);
        let uncovered = false;
        // What the course and the conversation say, against which a number is checked.
        const numbers = new NumberGuard(
          [
            JSON.stringify(deck),
            JSON.stringify(references ?? []),
            JSON.stringify(history),
            question,
          ].join(' '),
        );
        const sourceLine = effectiveKind === 'answer' ? new SourceLineFilter() : null;

        for await (const chunk of result) {
          const said = sourceLine ? sourceLine.push(chunk.text ?? '') : (chunk.text ?? '');
          const checked = sourceLine && isMeaning(sourceLine.source) ? numbers.push(said) : said;
          const delta = keepToScript(checked, language);
          // No source, so nothing she goes on to say can be trusted: the fixed reply instead.
          if (sourceLine && restsOnNothing(sourceLine.source, titles)) {
            inputTokens = chunk.usageMetadata?.promptTokenCount ?? inputTokens;
            outputTokens = chunk.usageMetadata?.candidatesTokenCount ?? outputTokens;
            uncovered = true;
            break;
          }
          if (delta) {
            spoken += delta;
            send({ type: 'text', delta });
          }
          if (chunk.usageMetadata) {
            inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
            outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
          }
        }

        const rest = uncovered ? '' : (sourceLine?.end() ?? '') + numbers.end();
        let held = keepToScript(rest, language);
        const nothingLeft = isMeaning(sourceLine?.source ?? null) && !`${spoken}${held}`.trim();
        if (uncovered || nothingLeft || (sourceLine && restsOnNothing(sourceLine.source, titles))) {
          held = notCoveredReply(language, room ? 'trainer-led' : 'ai-led');
        }
        if (held) {
          spoken += held;
          send({ type: 'text', delta: held });
        }

        const finalText = sanitiseForSpeech(spoken);

        // Counted here rather than in /api/tts, which is the other obvious place and
        // the wrong one. That route is called once per sentence, so metering there
        // would put a database write in front of every utterance in an app whose whole
        // design is to start speaking before generation finishes. This text is exactly
        // what will be spoken, and counting it costs one write per turn instead of
        // thirty. The trade is that a direct call to /api/tts goes uncounted, and
        // nothing in the app makes one.
        recordQuietly(gate.person.orgId, {
          geminiInputTokens: inputTokens,
          geminiOutputTokens: outputTokens,
          ttsCharacters: finalText.length,
          // Counted again on its own line, because Sarvam bills it, from a prepaid
          // credit, and the question of how much of that a session uses needs an answer.
          // Every Sarvam language, under the field's original name; see usage/types.ts.
          // OpenAI's languages are in ttsCharacters only: billed as used, not prepaid.
          hindiCharacters: spokenBySarvam(language) ? finalText.length : 0,
        });
        if (!finalText) {
          // Usually a passing upstream issue, so it is marked as worth asking again.
          const failure = await failurePayload(
            { provider: 'gemini', kind: 'bad_output', detail: 'The model returned no speech.' },
            failureContext,
          );
          send({
            type: 'error',
            message: failure.error,
            code: failure.code,
            retry: failure.retry,
            ref: failure.ref,
          });
        } else {
          send({ type: 'done', text: finalText });
        }
      } catch (error) {
        // An aborted request is the client hanging up, not a failure worth reporting.
        if (!request.signal.aborted) {
          const failure = await failurePayload(classifyThrown('gemini', error), failureContext);
          send({
            type: 'error',
            message: failure.error,
            code: failure.code,
            retry: failure.retry,
            ref: failure.ref,
          });
        }
      } finally {
        closed = true;
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
