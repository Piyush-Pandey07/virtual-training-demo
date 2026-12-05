'use client';

/**
 * The facilitator's screen in a trainer-led session (AI-01, AI-02, AI-08, AI-09).
 *
 * The facilitator runs the room and the deck. The trainer is silent until they hand
 * over, does only what it was handed (greet the group, explain the slide, answer a
 * question they relay, or ask an engagement question), and stops the moment they take
 * back control. The microphone is open only while the facilitator is asking the trainer
 * something, so nothing anybody else says in the room can set it off.
 *
 * The first hand-over starts the session. More than a few hours before its scheduled time
 * the facilitator is asked first, since a session started the day before it is due
 * cannot be cancelled and marks everybody arriving on the day as late. Closing is not
 * done here: it is on the session page, which asks before it too.
 *
 * This is the only device in a trainer-led session that uses a microphone (AI-45).
 * Participants never come here, and nothing on their own pages asks for one. While it is
 * open the screen says so, and it is closed, track and all, as soon as the question has
 * been heard or the facilitator takes back control.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { LessonPlanGaps } from '@/components/LessonPlanGaps';
import { MicIndicator } from '@/components/MicIndicator';
import { SlideRail } from '@/components/SlideRail';
import { SlideStage } from '@/components/SlideStage';
import { useSpeechInput } from '@/hooks/useSpeechInput';
import { useTtsPlayer } from '@/hooks/useTtsPlayer';
import { getClientSlide } from '@/lib/deck';
import { useDeck } from '@/lib/deck-context';
import { FAILURE_MESSAGES, describeFailure, readFailure } from '@/lib/failures/codes';
import { sanitiseForSpeech } from '@/lib/speech';
import { TRAINER_NAME } from '@/lib/trainer';
import { earlyStartQuestion } from '@/lib/training/confirmations';
import {
  openingSlide,
  rememberOpening,
  rememberSlide,
  slideRecorder,
  type SlideRecorder,
} from '@/lib/training/run-position';
import type { ChatEvent, HistoryTurn } from '@/lib/types';

type Turn = 'explain' | 'answer' | 'greet' | 'engage';
type Floor = 'facilitator' | 'listening' | 'thinking' | 'speaking';

interface Props {
  sessionId: string;
  /** When the session is due, for asking before it is started well ahead of that. */
  scheduledFor: string | null;
  /** Whether it has started already, in which case nothing is asked. */
  started: boolean;
  /** The slide the session record keeps, or the first when it keeps none (UAT issue 17). */
  startSlideId: number;
  attendees: string[];
  /**
   * Where the deck differs from its lesson plan, in words (AI-43). Shown for the whole
   * session, so the facilitator knows what Nova will skip or reorder before it happens.
   */
  planGaps?: string[];
}

const PRIMARY =
  'bg-azure text-mist hover:bg-teal hover:text-charcoal rounded-md px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50';
const SECONDARY =
  'ring-charcoal-line text-mist hover:ring-teal rounded-md px-4 py-2.5 text-sm font-semibold ring-1 transition-colors ring-inset disabled:cursor-not-allowed disabled:opacity-50';

const FLOOR_LABEL: Record<Floor, string> = {
  facilitator: 'You have the floor',
  listening: `${TRAINER_NAME} is listening to you`,
  thinking: `${TRAINER_NAME} is thinking`,
  speaking: `${TRAINER_NAME} is speaking`,
};

export function FacilitatorScreen({
  sessionId,
  scheduledFor,
  started,
  startSlideId,
  attendees,
  planGaps = [],
}: Props) {
  const deck = useDeck();
  // Where the facilitator was. It used to be slide 1 every time the screen opened. The
  // record is what a reload or another device reads; this tab's own last slide is used
  // after the browser's Back button, which brings the page back with the slide it was
  // first given (see run-position.ts).
  const [slideId, setSlideId] = useState(() =>
    openingSlide(
      sessionId,
      startSlideId,
      deck.slides.map((slide) => slide.id),
    ),
  );
  const [floor, setFloor] = useState<Floor>('facilitator');
  const [askedBy, setAskedBy] = useState('');
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [greeted, setGreeted] = useState(false);

  const historyRef = useRef<HistoryTurn[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  /**
   * What the room heard of each slide's explanation before the facilitator took control
   * back, so that Explain carries on from there rather than starting the slide again, as a
   * one-to-one session does after a question (5 December retest). Forgotten once a slide's
   * explanation is heard to the end.
   */
  const heardRef = useRef(new Map<number, string>());
  /** The explanation being given, until it ends or is stopped. */
  const explainingRef = useRef<{ slideId: number; stopped: boolean; heard: string } | null>(
    null,
  );
  const slideRef = useRef(slideId);
  useEffect(() => {
    slideRef.current = slideId;
  }, [slideId]);

  /**
   * Whether to go ahead with what the facilitator pressed. The first hand-over starts the
   * session, so if that is more than a few hours before its time they are asked first,
   * naming the time. Asked once: after a yes, or once it has started, nothing is asked
   * again. Called before anything on the screen changes, so a no leaves it as it was,
   * and with the time at the press, since the screen may have been open for hours.
   */
  const startConfirmedRef = useRef(started);
  const goAhead = useCallback(() => {
    if (startConfirmedRef.current) return true;
    const question = earlyStartQuestion(scheduledFor, new Date());
    if (question && !window.confirm(question)) return false;
    startConfirmedRef.current = true;
    return true;
  }, [scheduledFor]);

  const tts = useTtsPlayer({ deckId: deck.meta.id });
  const ttsRef = useRef(tts);
  useEffect(() => {
    ttsRef.current = tts;
  }, [tts]);

  /** Takes control back at once: the trainer stops mid-word and the microphone closes. */
  const takeBack = useCallback(() => {
    // Read before the player is stopped, which forgets what it has played.
    const explaining = explainingRef.current;
    if (explaining) {
      explainingRef.current = null;
      explaining.stopped = true;
      explaining.heard = sanitiseForSpeech(ttsRef.current.progress().heard);
      if (explaining.heard) {
        const before = heardRef.current.get(explaining.slideId);
        heardRef.current.set(
          explaining.slideId,
          before ? `${before} ${explaining.heard}` : explaining.heard,
        );
      }
    }
    abortRef.current?.abort();
    abortRef.current = null;
    ttsRef.current.interrupt();
    sttRef.current?.stop();
    setFloor('facilitator');
  }, []);

  const handOver = useCallback(
    async (turn: Turn, question?: string) => {
      takeBack();
      setError(null);
      const controller = new AbortController();
      abortRef.current = controller;
      setFloor('thinking');
      const explaining =
        turn === 'explain' ? { slideId: slideRef.current, stopped: false, heard: '' } : null;
      explainingRef.current = explaining;
      const soFar = explaining ? heardRef.current.get(explaining.slideId) : undefined;
      await ttsRef.current.unlock();

      let spoken = '';
      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deckId: deck.meta.id,
            kind: turn === 'answer' ? 'answer' : 'narrate',
            slideId: slideRef.current,
            history: historyRef.current,
            question,
            language: 'en',
            facilitated: { sessionId, turn, ...(askedBy ? { askedBy } : {}) },
            ...(soFar ? { soFar } : {}),
          }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          setError(describeFailure(await readFailure(response)));
          setFloor('facilitator');
          return;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let pending = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          const frames = pending.split('\n\n');
          pending = frames.pop() ?? '';
          for (const frame of frames) {
            const line = frame.split('\n').find((entry) => entry.startsWith('data: '));
            if (!line) continue;
            const event = JSON.parse(line.slice(6)) as ChatEvent;
            if (event.type === 'text') {
              if (!spoken) setFloor('speaking');
              spoken += event.delta;
              ttsRef.current.push(event.delta);
            } else if (event.type === 'error') {
              setError(event.ref ? `${event.message} (Reference ${event.ref})` : event.message);
            }
          }
        }
        ttsRef.current.flush();
        await ttsRef.current.waitUntilDone();
        // Heard to the end: the next Explain on this slide starts it afresh.
        if (explaining && !explaining.stopped) heardRef.current.delete(explaining.slideId);
      } catch (caught) {
        if ((caught as Error).name !== 'AbortError') setError(FAILURE_MESSAGES.connection);
      } finally {
        if (explainingRef.current === explaining) explainingRef.current = null;
        // A stopped explanation is remembered as far as the room heard it, not as written.
        const said = explaining?.stopped ? explaining.heard : spoken.trim();
        if (said) {
          historyRef.current = [
            ...historyRef.current,
            ...(question
              ? [{ speaker: 'trainee' as const, text: question, slideId: slideRef.current }]
              : []),
            {
              speaker: 'trainer' as const,
              text: said,
              slideId: explaining?.slideId ?? slideRef.current,
            },
          ].slice(-12);
        }
        if (abortRef.current === controller) {
          abortRef.current = null;
          setFloor('facilitator');
        }
      }
    },
    [askedBy, deck.meta.id, sessionId, takeBack],
  );

  const stt = useSpeechInput({
    // One question at a time: the microphone closes on the first thing heard, which is
    // the facilitator relaying it, and the trainer answers that.
    onUtterance: (text) => {
      sttRef.current?.stop();
      void handOver('answer', text);
    },
    onError: setError,
  });
  const sttRef = useRef<typeof stt | null>(null);
  useEffect(() => {
    sttRef.current = stt;
  }, [stt]);

  const listen = async () => {
    // Asked before the microphone opens: what it hears is handed over at once.
    if (!goAhead()) return;
    takeBack();
    await ttsRef.current.unlock();
    stt.setLanguage('en');
    stt.setKeyterms(deck.listenFor ?? []);
    setFloor('listening');
    // A microphone that did not open, because it was refused or missing, gives the floor
    // straight back rather than leaving the screen saying it is listening. Only if nothing
    // has taken the floor meanwhile: a hand-over started while this waited keeps it.
    if (!(await stt.start())) {
      setFloor((current) => (current === 'listening' ? 'facilitator' : current));
    }
  };

  useEffect(() => () => takeBack(), [takeBack]);

  /**
   * Keeps the session record on the slide this screen is on, so the screen reopens there.
   *
   * A move is sent once it has settled, so pressing Next through several slides is one
   * write on the free plan rather than one each, and one back to the slide the record
   * holds is none. Whatever is still waiting goes at once when the page is hidden, closed
   * or left, with keepalive so a reload does not cancel it. Best effort: a move that does
   * not arrive costs only where a reopened screen starts.
   */
  const recorderRef = useRef<SlideRecorder | null>(null);
  useEffect(() => {
    const recorder = slideRecorder({
      kept: startSlideId,
      send: (to) => {
        void fetch(`/api/training-sessions/${encodeURIComponent(sessionId)}/slide`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slideId: to }),
          keepalive: true,
        }).catch(() => undefined);
      },
    });
    recorderRef.current = recorder;
    rememberOpening(sessionId, startSlideId, slideRef.current);
    // Opened on this tab's own last slide, which the record may not have caught up with.
    recorder.moved(slideRef.current);
    const leaving = () => recorder.flush();
    const hidden = () => {
      if (document.visibilityState === 'hidden') recorder.flush();
    };
    window.addEventListener('pagehide', leaving);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', leaving);
      document.removeEventListener('visibilitychange', hidden);
      recorder.flush();
      if (recorderRef.current === recorder) recorderRef.current = null;
    };
  }, [sessionId, startSlideId]);

  const slide = getClientSlide(deck, slideId);
  const index = deck.slides.findIndex((entry) => entry.id === slideId);
  const busy = floor !== 'facilitator';
  const move = (to: number | undefined) => {
    if (to === undefined) return;
    takeBack();
    setSlideId(to);
    rememberSlide(sessionId, to);
    recorderRef.current?.moved(to);
  };

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div
          role="alert"
          className="border-logo-red/40 bg-logo-red/10 flex items-start gap-3 rounded-md border px-4 py-3"
        >
          <p className="text-mist flex-1 text-sm">{error}</p>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-muted hover:text-mist text-sm font-semibold"
          >
            Dismiss
          </button>
        </div>
      )}

      <LessonPlanGaps gaps={planGaps} audience="facilitator" compact />

      {slide && <SlideStage slide={slide} dimmed={false} />}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-4">
          <SlideRail
            currentId={slideId}
            coveredIds={[]}
            onSelect={(id) => move(id)}
            disabled={false}
            gated={false}
          />
          <div className="flex gap-2">
            <button
              type="button"
              className={SECONDARY}
              disabled={index <= 0}
              onClick={() => move(deck.slides[index - 1]?.id)}
            >
              Previous
            </button>
            <button
              type="button"
              className={SECONDARY}
              disabled={index >= deck.slides.length - 1}
              onClick={() => move(deck.slides[index + 1]?.id)}
            >
              Next slide
            </button>
          </div>
        </div>

        <section
          aria-labelledby="handover-heading"
          className="border-charcoal-line bg-charcoal-soft rounded-xl border p-4"
        >
          <h2 id="handover-heading" className="text-sm font-semibold">
            Hand over to {TRAINER_NAME}
          </h2>
          <p role="status" aria-live="polite" className="text-teal mt-1 text-sm">
            {FLOOR_LABEL[floor]}
          </p>
          <MicIndicator state={stt.state} className="mt-2" />

          {busy ? (
            <button type="button" onClick={takeBack} className={`${PRIMARY} mt-4 w-full`}>
              Take back control
            </button>
          ) : (
            <div className="mt-4 flex flex-col gap-2">
              {!greeted && (
                <button
                  type="button"
                  className={PRIMARY}
                  onClick={() => {
                    if (!goAhead()) return;
                    setGreeted(true);
                    void handOver('greet');
                  }}
                >
                  Greet the group
                </button>
              )}
              <button
                type="button"
                className={PRIMARY}
                onClick={() => {
                  if (goAhead()) void handOver('explain');
                }}
              >
                Explain this slide
              </button>
              <button
                type="button"
                className={SECONDARY}
                onClick={() => {
                  if (goAhead()) void handOver('engage');
                }}
              >
                Ask the group an engagement question
              </button>
            </div>
          )}

          <div className="border-charcoal-line mt-5 border-t pt-4">
            <label htmlFor="asked-by" className="block text-sm font-semibold">
              Who asked?
            </label>
            <select
              id="asked-by"
              value={askedBy}
              onChange={(event) => setAskedBy(event.target.value)}
              className="bg-charcoal text-mist ring-charcoal-line mt-2 w-full rounded-md px-3 py-2 text-sm ring-1 ring-inset"
            >
              <option value="">The group</option>
              {attendees.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`${SECONDARY} mt-3 w-full`}
              disabled={busy}
              onClick={() => void listen()}
            >
              Say the question to {TRAINER_NAME}
            </button>
            <form
              className="mt-3 flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const question = typed.trim();
                // A no keeps the typed question, to send once it is time.
                if (!question || !goAhead()) return;
                setTyped('');
                void handOver('answer', question);
              }}
            >
              <label htmlFor="typed-question" className="sr-only">
                Or type the question
              </label>
              <input
                id="typed-question"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder="Or type the question"
                className="bg-charcoal text-mist placeholder:text-muted ring-charcoal-line min-w-0 flex-1 rounded-md px-3 py-2 text-sm ring-1 ring-inset"
              />
              <button type="submit" className={SECONDARY} disabled={busy || !typed.trim()}>
                Ask
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}
