/** Shared types for the training session, used on both the client and the server. */

/** What the trainer has been asked to produce on this turn. */
export type TurnKind =
  /** Teach the current slide from scratch. */
  | 'narrate'
  /** Answer a question the trainee asked. */
  | 'answer'
  /** Close the session with a recap. */
  | 'recap'
  /** Put a short set of check questions to the trainee. */
  | 'quiz';

/**
 * The shape of answer a question is asking for. Detected from the wording, so a
 * request to simplify and a request to go deeper get genuinely different replies.
 */
export type AnswerStyle =
  | 'default'
  | 'simpler'
  | 'example'
  | 'standard'
  | 'deeper'
  /**
   * A question asking for an enumeration.
   *
   * Its own register because the others cannot hold one. "What are the four
   * classification tiers" fell through to `default`, was told three sentences, and
   * came back at 107 words. Naming four things and leaving three unexplained is a
   * wrong answer rather than a long one, and the deck's own key points treat a tier
   * without its handling rule as not worth saying.
   */
  | 'list';

/**
 * A running read on the trainee, so the trainer adapts across the session rather
 * than treating every turn as the first one.
 */
export interface LearnerProfile {
  /** How many questions they have asked. */
  questionsAsked: number;
  /** Slides they have asked about, most engaged first is not required. */
  curiousAbout: number[];
  /** They have asked for something to be simplified at least once. */
  prefersSimpler: boolean;
  /** They have asked for more depth at least once. */
  prefersDepth: boolean;
  /** They have asked about the standard itself, so clause references are welcome. */
  askedForStandard: boolean;
}

/**
 * The language a session is held in, chosen on the lobby and fixed with the voice.
 *
 * English is spoken by Deepgram, exactly as every session was before there was a
 * choice. Hindi is spoken by Sarvam, because Deepgram has no Hindi voice at all and
 * reads Devanagari with English phonetics rather than refusing it.
 */
/**
 * The languages a session can be held in. What each one means for the voice, the
 * listening and the prompt is in languages.ts.
 */
export type SessionLanguage =
  | 'en'
  | 'en-IN'
  | 'hi'
  | 'mr'
  | 'ta'
  | 'te'
  | 'kn'
  | 'ml'
  | 'bn'
  | 'gu'
  | 'ar'
  | 'ms'
  | 'id'
  | 'tl'
  | 'vi';

/** Who said a given line. */
export type Speaker = 'trainer' | 'trainee';

/** One line of the running conversation. */
export interface TranscriptEntry {
  id: string;
  speaker: Speaker;
  text: string;
  /** Slide that was on screen when the line was said. */
  slideId: number;
  /** Epoch milliseconds. */
  at: number;
  /** True while speech to text is still refining this line. */
  interim?: boolean;
}

/** Compact history entry sent to the model. Keeps the request payload small. */
export interface HistoryTurn {
  speaker: Speaker;
  text: string;
  slideId: number;
}

/** Request body for POST /api/chat. */
export interface ChatRequest {
  /** Which deck to run. Defaults to the only one there is. */
  deckId?: string;
  kind: TurnKind;
  /** Slide currently on screen. */
  slideId: number;
  /** Conversation so far, oldest first. */
  history: HistoryTurn[];
  /** The trainee's question. Required when kind is 'answer'. */
  question?: string;
  /** Optional trainee name, used to make the session feel personal. */
  traineeName?: string;
  /** Slides the trainer has already taught, so it can refer back accurately. */
  coveredSlideIds?: number[];
  /** What the session has learned about the trainee so far. */
  learner?: LearnerProfile;
  /**
   * For a narration: what was already heard of this slide before a question stopped it,
   * when it cannot be picked up from the same sentence. The trainer carries on from there.
   */
  soFar?: string;
  /** What the trainer speaks in. Absent means English, as before there was a choice. */
  language?: SessionLanguage;
  /**
   * The voice the delegate chose, as an id from /api/voices.
   *
   * Needed here as well as by the speech route, because Hindi marks the speaker's
   * gender in the verb: a male voice saying "मैं बताती हूँ" sounds wrong to anybody who
   * speaks it, so the trainer has to know which voice it is speaking in.
   */
  voice?: string;
  /**
   * Present for a hand-over in a trainer-led session, absent for a one-to-one turn.
   * Everything about the room is read from the session on the server; this only says
   * which session, what the facilitator handed over for, and who asked.
   */
  facilitated?: {
    sessionId: string;
    turn: 'explain' | 'answer' | 'greet' | 'engage';
    askedBy?: string;
  };
}

/** Server sent events emitted by POST /api/chat. */
export type ChatEvent =
  /** A chunk of the trainer's spoken reply. */
  | { type: 'text'; delta: string }
  /** The trainer wants a different slide on screen. */
  | { type: 'nav'; slideId: number; reason: string }
  /**
   * The trainer has finished this turn.
   *
   * This used to carry the slide's discussion prompts as `suggestedFollowUps`,
   * which nothing read and which handed the trainee the openers the trainer was
   * about to use on them.
   */
  | { type: 'done'; text: string }
  | {
      type: 'error';
      /** The standard message for `code`, never a provider's own words. */
      message: string;
      code?: import('./failures/codes').FailureCode;
      retry?: boolean;
      ref?: string;
    };

/** Response body for POST /api/deepgram/token. */
export interface DeepgramTokenResponse {
  /** Short-lived JWT for use from the browser. */
  token: string;
  /** Seconds until the token expires. */
  expiresIn: number;
  /**
   * WebSocket subprotocol scheme to pair with the token. Deepgram mirrors the
   * Authorization scheme here, so a JWT from /v1/auth/grant uses 'bearer'.
   */
  scheme: 'bearer' | 'token';
  /** Speech to text model the client should request. */
  model: string;
  /** Whether to opt the live connection out of Deepgram's model training (AI-45). */
  mipOptOut?: boolean;
}

/** High level state of the session, which drives the whole interface. */
export type SessionPhase =
  /** Nothing started yet. */
  | 'idle'
  /** Asking for microphone permission and minting a token. */
  | 'connecting'
  /** The trainer is speaking. */
  | 'speaking'
  /** The trainer has finished and is waiting for the trainee. */
  | 'listening'
  /** A reply is being generated. */
  | 'thinking'
  /** Session complete. */
  | 'ended'
  | 'error';

/** Aggregate status of the microphone and transcription socket. */
export type MicState = 'off' | 'requesting' | 'live' | 'denied' | 'error';
