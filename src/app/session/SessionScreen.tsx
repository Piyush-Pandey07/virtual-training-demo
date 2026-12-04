'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { BrandHeader } from '@/components/BrandHeader';
import { SessionControls } from '@/components/SessionControls';
import { SlideRail } from '@/components/SlideRail';
import { SlideStage } from '@/components/SlideStage';
import { TrainerPanel } from '@/components/TrainerPanel';
import { VoicePicker } from '@/components/VoicePicker';
import { useTrainingSession, type ResumeState } from '@/hooks/useTrainingSession';
import type { StepAfterSession } from '@/lib/assessments/after-session';
import { getClientSlide } from '@/lib/deck';
import { useDeck } from '@/lib/deck-context';
import { describeFailure } from '@/lib/failures/codes';
import { completionPercentOf } from '@/lib/roster/completion';
import { shortOfCompletion } from '@/lib/session-end';
import { TRAINER_NAME } from '@/lib/trainer';
import type { SessionLanguage } from '@/lib/types';

interface HealthState {
  ready: boolean;
  missing: string[];
}

/** How long the end of a session is shown before its next step is opened. */
const NEXT_STEP_MS = 6_000;

/** For reading something about the browser that never changes while the page is open. */
const neverChanges = () => () => undefined;

/**
 * Pre-session screen. Collects an optional name, the session's language and the
 * trainer's voice, and unlocks audio on the click. The learner profile is not asked for
 * here: where profiles are switched on, it is completed on the consent page before
 * anybody reaches a session.
 */
function Lobby({
  onStart,
  connecting,
  resume,
}: {
  onStart: (name: string, voice?: string, language?: SessionLanguage) => void;
  connecting: boolean;
  resume: ResumeState | null;
}) {
  const deck = useDeck();
  const [name, setName] = useState('');
  /** English until somebody chooses otherwise, which is every session before Hindi. */
  const [language, setLanguage] = useState<SessionLanguage>('en');
  /** Null until the picker has loaded and preselected the default. */
  const [voice, setVoice] = useState<string | null>(null);
  const start = () => onStart(name, voice ?? undefined, language);
  const [health, setHealth] = useState<HealthState | null>(null);

  // Checked before the trainee is asked for their microphone. On a fresh
  // deployment with an environment variable missing, the alternative is granting
  // microphone access and only then being told the session cannot start.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      // Read whatever the status. A deployment that is not ready now answers 503 with
      // the same body, for the uptime monitor's sake, and that body is exactly what the
      // lobby needs in order to block the start button and say why.
      .then((response) => response.json() as Promise<HealthState>)
      .then((body: HealthState | null) => {
        if (!cancelled && body) setHealth(body);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const blocked = health !== null && !health.ready;

  // Whether this browser can play sound from a page at all. A few cannot: some in-app
  // browsers, opened from a link in a chat or mail app, and very old ones. Starting there
  // threw before anything was said, and the session sat on "Connecting" for good with
  // no word of why. Read from the browser once it is there; the server, which has none
  // to ask, assumes it can.
  const soundless = useSyncExternalStore(
    neverChanges,
    () => typeof window.AudioContext === 'undefined',
    () => false,
  );

  return (
    <div className="mx-auto w-full max-w-lg px-5 py-16">
      <Link
        href="/"
        className="text-muted hover:text-teal mb-6 inline-flex items-center gap-1.5 text-sm transition-colors"
      >
        <span aria-hidden="true">&larr;</span> Back
      </Link>

      <h1 className="text-3xl font-bold">{deck.meta.title}</h1>
      <p className="text-muted mt-3 leading-relaxed">
        {TRAINER_NAME} will present {deck.totalSlides} slides and answer anything you ask along the
        way. Around {deck.estimatedMinutes} minutes, plus your questions.
      </p>

      {resume && resume.percent > 0 && (
        <div className="border-charcoal-line bg-charcoal-soft mt-6 rounded-xl border p-4">
          <p className="text-mist text-sm font-semibold">
            You are {resume.percent}% through this session.
          </p>
          <p className="text-muted mt-1 text-sm leading-relaxed">
            {resume.coveredSlideIds.length} of {deck.totalSlides} slides have been taught. Picking
            up from the first one you have not heard.
          </p>
        </div>
      )}

      <label htmlFor="trainee-name" className="mt-8 block text-sm font-semibold">
        Your first name
        <span className="text-muted ml-2 font-normal">optional</span>
      </label>
      <input
        id="trainee-name"
        type="text"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !connecting) start();
        }}
        placeholder="So the trainer can address you"
        className="bg-charcoal-soft text-mist placeholder:text-muted ring-charcoal-line focus:ring-teal mt-2 w-full rounded-md px-3.5 py-2.5 text-sm ring-1 ring-inset"
      />

      <VoicePicker
        language={language}
        onLanguageChange={setLanguage}
        value={voice}
        onChange={setVoice}
        disabled={connecting}
      />

      {blocked && (
        <div
          role="alert"
          className="border-logo-red/40 bg-logo-red/10 mt-6 rounded-md border p-4 text-sm"
        >
          <p className="font-semibold">This deployment is not configured yet.</p>
          <p className="text-muted mt-1">
            Missing {health?.missing.join(' and ')}. Whoever deployed this needs to add{' '}
            {health?.missing.length === 1 ? 'it' : 'them'} to the environment variables and
            redeploy.
          </p>
        </div>
      )}

      {soundless && (
        <div
          role="alert"
          className="border-logo-red/40 bg-logo-red/10 mt-6 rounded-md border p-4 text-sm"
        >
          <p className="font-semibold">This browser cannot play {TRAINER_NAME}&apos;s voice.</p>
          <p className="text-muted mt-1">
            It has no way to play sound from a page. Open this page in Chrome, Safari or Edge. If
            you opened it from a link inside another app, use that app&apos;s &quot;Open in
            browser&quot; option.
          </p>
        </div>
      )}

      <button
        type="button"
        onClick={start}
        disabled={connecting || blocked || soundless}
        className="bg-azure text-mist hover:bg-teal hover:text-charcoal mt-6 w-full rounded-md px-6 py-3 text-base font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60"
      >
        {connecting
          ? 'Connecting'
          : resume && resume.percent > 0
            ? 'Resume the session'
            : 'Start the session'}
      </button>

      <p className="text-muted mt-4 text-sm">
        Your browser will ask for microphone access. Headphones are recommended, otherwise the
        trainer&apos;s voice can carry into your microphone. If you would rather not use a
        microphone, start anyway and type your questions instead.
      </p>
    </div>
  );
}

/**
 * The session itself.
 *
 * Split out of the route so the route can be a server component: it loads the
 * deck, narrows it to what the browser may see, and hands that down. This half
 * never sees a presenter note.
 */
export function SessionScreen({
  reviewed,
  resume = null,
  afterSession = null,
}: {
  reviewed: boolean;
  resume?: ResumeState | null;
  /** The post-session assessment or feedback, when either is still to do. */
  afterSession?: { step: StepAfterSession; href: string; label: string } | null;
}) {
  const deck = useDeck();
  const session = useTrainingSession(resume);
  const slide = getClientSlide(deck, session.slideId);
  const showLobby = session.phase === 'idle';
  const busy = session.phase === 'thinking' || session.phase === 'connecting';
  // The step after the session opens only once it is completed (UAT issue 12). Ended
  // short of that, the link it offered led to a page that turned them away, so the card
  // says so instead, with how far through they are. The last slide's reply may still be
  // on its way when they press Stop, and the card changes when it lands.
  const stepWaits = afterSession !== null && !session.standing.complete;

  // Wrapped up with everything done: the next step opens by itself, after long enough to
  // read that it will. Not after Stop, which is somebody choosing to leave.
  const router = useRouter();
  const [staying, setStaying] = useState(false);
  const openNext =
    session.phase === 'ended' &&
    session.endedBy === 'wrapped-up' &&
    session.standing.complete &&
    !staying
      ? afterSession
      : null;
  const nextHref = openNext?.href ?? null;
  useEffect(() => {
    if (!nextHref) return;
    const timer = setTimeout(() => router.push(nextHref), NEXT_STEP_MS);
    return () => clearTimeout(timer);
  }, [nextHref, router]);

  /**
   * The slide rail was gated on `busy`, which is the wrong condition twice over.
   *
   * It left the chips live in the `ended` phase, so clicking one restarted the
   * trainer on a session whose microphone had already been torn down: the
   * "Session complete" card vanished and the trainer talked on with no way to
   * hear anyone. It also disabled the chips for the whole ten seconds a turn
   * takes, which contradicts Previous and Next right beside them.
   *
   * `busy` is still right for dimming the slide, which is exactly what it means.
   */
  const navLocked = session.phase === 'connecting' || session.phase === 'ended' || session.paused;

  return (
    <div className="flex min-h-screen flex-col">
      <BrandHeader>
        {!showLobby && (
          <Link href="/" className="text-muted hover:text-teal text-sm transition-colors">
            Leave session
          </Link>
        )}
      </BrandHeader>

      {!reviewed && (
        <div className="border-charcoal-line bg-charcoal-soft border-b px-5 py-2.5 sm:px-8">
          <p className="text-muted text-sm">
            <span className="text-mist font-semibold">This deck is a draft.</span> Nobody has
            checked what the trainer says about it yet, so treat anything it tells you as
            unverified.
          </p>
        </div>
      )}

      {/*
        The trainer is talking and nobody can hear it.
        
        Not dismissible, unlike the error above, because dismissing it would leave
        somebody watching a silent session that also records no progress: a slide
        counts as taught only once its narration finishes playing, and in a suspended
        audio context it never does. Two sessions ended at zero per cent that way.

        The button is the fix rather than a nicety. A browser that refused playback
        without a gesture it recognises will accept one, and resuming from the click
        is what makes the rest of the session audible.
      */}
      {session.audioInaudible && (
        <div
          role="alert"
          className="border-logo-red/40 bg-logo-red/10 flex flex-wrap items-center gap-3 border-b px-5 py-3 sm:px-8"
        >
          <p className="text-mist flex-1 text-sm">
            <span className="text-logo-red font-semibold">You will not hear the trainer.</span> Your
            browser is holding back the sound. Nothing you do from here will be marked as completed
            until it plays, because a slide only counts once you have heard it.
          </p>
          <button
            type="button"
            onClick={() => void session.retryAudio()}
            className="bg-azure text-mist hover:bg-teal hover:text-charcoal shrink-0 rounded-md px-4 py-2 text-sm font-semibold transition-colors"
          >
            Turn the sound on
          </button>
        </div>
      )}

      {/*
        The trainer is held on a sentence it could not fetch, almost always because the
        connection dropped. It tries again on its own and carries on from the same
        sentence, so this says so and offers a way to try now, rather than an error to
        dismiss. Hidden while paused: the trainee's own pause says enough.
      */}
      {session.speechHeld && !session.paused && (
        <div
          role="status"
          aria-live="polite"
          className="border-azure/40 bg-azure/10 flex flex-wrap items-center gap-3 border-b px-5 py-3 sm:px-8"
        >
          <p className="text-mist flex-1 text-sm">
            <span className="text-teal font-semibold">
              {session.speechHeld.retry ? 'Reconnecting.' : 'Nova has stopped.'}
            </span>{' '}
            {describeFailure(session.speechHeld)}
          </p>
          <button
            type="button"
            onClick={session.carryOn}
            className="bg-azure text-mist hover:bg-teal hover:text-charcoal shrink-0 rounded-md px-4 py-2 text-sm font-semibold transition-colors"
          >
            {session.speechHeld.retry ? 'Try now' : 'Try again'}
          </button>
        </div>
      )}

      {session.error && (
        <div
          role="alert"
          className="border-logo-red/40 bg-logo-red/10 flex items-start gap-3 border-b px-5 py-3 sm:px-8"
        >
          <p className="text-mist flex-1 text-sm">{session.error}</p>
          <button
            type="button"
            onClick={session.dismissError}
            className="text-muted hover:text-mist shrink-0 text-sm font-semibold transition-colors"
          >
            Dismiss
          </button>
        </div>
      )}

      {showLobby ? (
        <main className="flex-1">
          <Lobby
            connecting={session.phase === 'connecting'}
            onStart={(name, voice, language) => void session.startSession(name, voice, language)}
            resume={resume}
          />
        </main>
      ) : (
        // No transcript. The session reads as a presentation rather than a chat
        // window, so the slide takes the room the conversation log used to.
        <main className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col gap-4 px-5 py-5 sm:px-8">
          {slide && <SlideStage slide={slide} dimmed={busy || session.paused} />}

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="flex min-w-0 flex-col gap-4">
              <SlideRail
                currentId={session.slideId}
                coveredIds={session.coveredSlideIds}
                onSelect={session.goToSlide}
                disabled={navLocked}
              />

              {/* Beside the buttons they answer, not at the top of a page that may be scrolled. */}
              {session.notice && (
                <div
                  role="status"
                  aria-live="polite"
                  className="border-azure/40 bg-azure/10 text-mist rounded-xl border px-4 py-3 text-sm"
                >
                  {session.notice}
                </div>
              )}

              {session.carryOnOffer && (
                <div
                  role="status"
                  aria-live="polite"
                  className="border-azure/40 bg-azure/10 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3"
                >
                  <p className="text-mist flex-1 text-sm">
                    {session.carryOnOffer.auto
                      ? `${TRAINER_NAME} will carry on in a moment. Ask another question, or press Wait.`
                      : `Press Continue when you are ready for ${TRAINER_NAME} to carry on.`}
                  </p>
                  {session.carryOnOffer.auto && (
                    <button
                      type="button"
                      onClick={session.holdFloor}
                      className="ring-charcoal-line text-mist hover:ring-teal shrink-0 rounded-md px-4 py-2 text-sm font-semibold ring-1 transition-colors ring-inset"
                    >
                      Wait
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={session.continueTeaching}
                    className="bg-azure text-mist hover:bg-teal hover:text-charcoal shrink-0 rounded-md px-4 py-2 text-sm font-semibold transition-colors"
                  >
                    Continue
                  </button>
                </div>
              )}

              <SessionControls
                phase={session.phase}
                micState={session.micState}
                slideId={session.slideId}
                trainerSpeaking={session.trainerSpeaking}
                paused={session.paused}
                muted={session.muted}
                onToggleMute={session.toggleMute}
                onTyping={session.setTyping}
                onPause={() => void session.pauseSession()}
                onResume={() => void session.resumeSession()}
                onPrevious={session.previousSlide}
                onNext={session.nextSlide}
                onRepeat={session.repeatSlide}
                onQuiz={session.askQuiz}
                onInterrupt={session.interruptTrainer}
                onEnd={session.endSession}
                onAskByText={session.askByText}
              />
            </div>

            <aside className="flex flex-col gap-4">
              <TrainerPanel
                role={deck.meta.trainerRole}
                phase={session.phase}
                micState={session.micState}
                micLevel={session.micLevel}
                // Audio is held mid-word while paused, so the avatar should be still
                // rather than mouthing along to nothing.
                speaking={session.trainerSpeaking && !session.paused && !session.speechHeld}
                transcribing={session.transcribing}
                transport={session.sttTransport}
                heard={session.interim}
                paused={session.paused}
                muted={session.muted}
                held={
                  session.speechHeld ? (session.speechHeld.retry ? 'waiting' : 'stopped') : null
                }
              />

              {session.phase === 'ended' && (
                <div className="border-charcoal-line bg-charcoal-soft rounded-xl border p-4">
                  <p className="text-sm font-semibold">
                    {session.standing.complete ? 'Session complete' : 'Session ended'}
                  </p>
                  <p className="text-muted mt-1 text-sm">
                    You covered {session.coveredSlideIds.length} of {deck.totalSlides} slides.
                  </p>
                  {/*
                    Short of completion, whatever ended it, the card says how far through they
                    are and that what was taught is kept, and, after Stop, that they stopped
                    (UAT issue 13). The step waiting, if any, is said in the same breath.
                  */}
                  {!session.standing.complete && (
                    <p className="text-muted mt-2 text-sm leading-relaxed">
                      {shortOfCompletion({
                        endedBy: session.endedBy ?? 'stopped',
                        step: afterSession?.step ?? null,
                        percent: session.standing.percent,
                        completeAt: completionPercentOf(deck.meta),
                        taught: session.coveredSlideIds.length,
                      }).join(' ')}
                    </p>
                  )}
                  {openNext && (
                    <p role="status" className="text-mist mt-2 text-sm">
                      Opening your next step in a few seconds.{' '}
                      <button
                        type="button"
                        onClick={() => setStaying(true)}
                        className="text-teal underline"
                      >
                        Stay here
                      </button>
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Link
                      href={stepWaits ? '/' : (afterSession?.href ?? '/')}
                      className="bg-azure text-mist hover:bg-teal hover:text-charcoal inline-block rounded-md px-4 py-2 text-sm font-semibold transition-colors"
                    >
                      {stepWaits
                        ? 'Back to your training'
                        : (afterSession?.label ?? 'Back to the start')}
                    </Link>
                    {/*
                      Resuming from this page is a fresh load rather than a way back to the
                      lobby inside it: the lobby then shows what the server now holds, and a
                      running session never returns to the lobby (see voice.test.ts).
                    */}
                    {!session.standing.complete && (
                      <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="ring-charcoal-line text-mist hover:ring-teal rounded-md px-4 py-2 text-sm font-semibold ring-1 transition-colors ring-inset"
                      >
                        {session.coveredSlideIds.length > 0 ? 'Resume' : 'Start again'}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </aside>
          </div>
        </main>
      )}
    </div>
  );
}
