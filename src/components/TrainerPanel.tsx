'use client';

import { TRAINER_NAME } from '@/lib/trainer';
import type { SttTransport } from '@/hooks/useSpeechInput';
import type { MicState, SessionPhase } from '@/lib/types';

import { MicIndicator } from './MicIndicator';

/** Plain-language status line, so the trainee always knows whose turn it is. */
function statusFor(
  phase: SessionPhase,
  micState: MicState,
  transcribing: boolean,
  paused: boolean,
  held: 'waiting' | 'stopped' | null,
  muted: boolean,
): { label: string; tone: string } {
  // First, because a pause is the trainee's own choice and outranks whatever the turn
  // underneath it was doing when it was held.
  if (paused) return { label: 'Paused', tone: 'text-muted' };
  if (phase === 'error') return { label: 'Something went wrong', tone: 'text-logo-red' };
  // Said here as well as in the banner, because the banner sits at the top of the page
  // and a trainee scrolled down to the slide would otherwise read "is speaking" over
  // silence.
  if (held === 'waiting') return { label: 'Reconnecting', tone: 'text-azure-bright' };
  if (held === 'stopped') return { label: `${TRAINER_NAME} has stopped`, tone: 'text-logo-red' };
  // Batch transport only. Worth showing, because the transcript lands a beat
  // after the trainee stops rather than appearing as they speak.
  if (transcribing) return { label: 'Getting that down', tone: 'text-teal' };
  if (phase === 'connecting') return { label: 'Connecting', tone: 'text-muted' };
  if (phase === 'thinking') return { label: 'Thinking', tone: 'text-teal' };
  if (phase === 'speaking') return { label: `${TRAINER_NAME} is speaking`, tone: 'text-teal' };
  // Ended, not complete: stopping early ends it too, and complete is a word the steps
  // after the session use for reaching the deck's completion point (UAT issue 12).
  if (phase === 'ended') return { label: 'Session ended', tone: 'text-muted' };
  if (phase === 'listening') {
    if (muted) return { label: 'Your turn. Your microphone is muted', tone: 'text-muted' };
    if (micState === 'live') return { label: 'Listening, go ahead', tone: 'text-azure-bright' };
    if (micState === 'denied') return { label: 'Microphone blocked', tone: 'text-logo-red' };
    return { label: 'Your turn', tone: 'text-muted' };
  }
  return { label: 'Ready', tone: 'text-muted' };
}

interface TrainerPanelProps {
  phase: SessionPhase;
  micState: MicState;
  micLevel: number;
  speaking: boolean;
  transcribing: boolean;
  transport: SttTransport | null;
  /** Live partial transcript of what the trainee is saying right now. */
  heard: string;
  paused: boolean;
  /**
   * Held on a sentence that could not be fetched: `waiting` while it retries on its own,
   * `stopped` when it will only try again when asked.
   */
  held?: 'waiting' | 'stopped' | null;
  /** The trainee has muted their microphone. */
  muted?: boolean;
  /** What kind of trainer this deck has, as its details give it: "an information security trainer". */
  role?: string;
}

/**
 * The deck's trainer role as a label beside the name. It was fixed to "Information
 * security trainer" and so read that way on every deck, the data centre one included
 * (3 December retest).
 */
export function roleLabel(role: string | undefined): string {
  const bare = (role ?? '').trim().replace(/^(a|an|the)\s+/i, '');
  return bare ? bare.charAt(0).toUpperCase() + bare.slice(1) : 'Trainer';
}

/**
 * The trainer's presence: an avatar that reacts while speaking, the current
 * status, and a live microphone level so the trainee can see they are being
 * heard before they say anything important.
 *
 * With the transcript gone this is the only feedback that speech was picked up
 * correctly, so it also shows the words as they are recognised. That matters
 * because speech to text does mishear the occasional term, and without it a
 * garbled question looks like the trainer simply misunderstood.
 */
export function TrainerPanel({
  phase,
  micState,
  micLevel,
  speaking,
  transcribing,
  transport,
  heard,
  paused,
  held = null,
  muted = false,
  role,
}: TrainerPanelProps) {
  const status = statusFor(phase, micState, transcribing, paused, held, muted);
  const listening = phase === 'listening' && micState === 'live';

  return (
    <section className="border-charcoal-line bg-charcoal-soft rounded-xl border p-4">
      <div className="flex items-center gap-4">
        <div className="relative grid h-14 w-14 shrink-0 place-items-center">
          {speaking && (
            <>
              <span className="ring-out border-teal absolute inset-0 rounded-full border-2" />
              <span className="ring-out-delayed border-teal absolute inset-0 rounded-full border-2" />
            </>
          )}
          <span
            className={`relative grid h-12 w-12 place-items-center rounded-full text-lg font-bold transition-colors ${
              speaking ? 'bg-teal text-charcoal' : 'bg-azure text-mist'
            }`}
          >
            {TRAINER_NAME.charAt(0)}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-mist text-sm font-semibold">
            {TRAINER_NAME}
            <span className="text-muted ml-2 font-normal">{roleLabel(role)}</span>
          </p>

          <p className={`mt-0.5 flex items-center gap-1.5 text-sm ${status.tone}`}>
            {status.label}
            {(phase === 'thinking' || transcribing) && (
              <span className="dot-pulse inline-flex gap-0.5" aria-hidden="true">
                <span>.</span>
                <span>.</span>
                <span>.</span>
              </span>
            )}
          </p>

          {/* Microphone level. Only meaningful while the trainee has the floor. */}
          <div
            className="bg-charcoal mt-2 h-1 w-full overflow-hidden rounded-full"
            role="meter"
            aria-label="Microphone level"
            aria-valuenow={Math.round(micLevel * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`h-full rounded-full transition-[width] duration-75 ${
                listening ? 'bg-azure-bright' : 'bg-charcoal-line'
              }`}
              style={{ width: `${Math.min(100, Math.round(micLevel * 100))}%` }}
            />
          </div>

          {/*
            Whether the microphone is open at all (AI-45). In a one-to-one session it
            stays open while the trainer speaks, so the trainee can interrupt, and closes
            on a pause or at the end, so this is not the same as the status line above.
          */}
          <MicIndicator state={micState} muted={muted} className="mt-2" />

          {transport === 'batch' && (
            <p className="text-muted mt-1.5 text-xs">
              Pause briefly when you finish speaking, then your question is sent across.
            </p>
          )}
        </div>
      </div>

      {heard.trim() && (
        <p
          className="border-charcoal-line text-muted mt-3 border-t pt-3 text-sm italic"
          aria-live="polite"
        >
          {heard}
        </p>
      )}
    </section>
  );
}
