/**
 * What the trainer says when the course material does not answer a question (D-17).
 *
 * Told to say so herself she did in English, but in Marathi she wrote that she had no source
 * and then gave a minimum password length anyway, in more than half of 38 replies. So once
 * she has said there is no source, what follows is not hers to write: the reply is one of
 * these, and the rest of what she was writing is dropped.
 *
 * English words are kept in English, as the languages' own instructions ask. Each says the
 * same two things: the course material does not cover it, and who can help.
 */

import { SOURCE_LABEL } from './answer-source';
import { languageInfo } from './languages';
import type { SessionLanguage } from './types';

type Mode = 'ai-led' | 'trainer-led';

const REPLY: Record<SessionLanguage, (who: string) => string> = {
  en: (who) => `The course material does not cover that. Your ${who} can help you with it.`,
  'en-IN': (who) => `The course material does not cover that. Your ${who} can help you with it.`,
  hi: (who) => `यह जानकारी course material में नहीं है। इसके लिए अपने ${who} से पूछिए।`,
  mr: (who) => `ही माहिती course material मध्ये नाही. त्यासाठी तुमच्या ${who} ला विचारा.`,
  ta: (who) => `இந்த தகவல் course material-ல் இல்லை. இதற்கு உங்கள் ${who}-ஐ கேளுங்கள்.`,
  te: (who) => `ఈ సమాచారం course material లో లేదు. దీని కోసం మీ ${who} ని అడగండి.`,
  kn: (who) => `ಈ ಮಾಹಿತಿ course material ನಲ್ಲಿ ಇಲ್ಲ. ಇದಕ್ಕಾಗಿ ನಿಮ್ಮ ${who} ಅವರನ್ನು ಕೇಳಿ.`,
  ml: (who) => `ഈ വിവരം course material-ൽ ഇല്ല. ഇതിനായി നിങ്ങളുടെ ${who}-നോട് ചോദിക്കൂ.`,
  bn: (who) => `এই তথ্য course material-এ নেই। এর জন্য আপনার ${who}-কে জিজ্ঞেস করুন।`,
  gu: (who) => `આ માહિતી course material માં નથી. આ માટે તમારા ${who} ને પૂછો.`,
  ar: (who) => `هذه المعلومة غير موجودة في course material. اسأل الـ ${who} عنها.`,
  ms: (who) => `Maklumat ini tiada dalam course material. Sila tanya ${who} anda.`,
  id: (who) => `Informasi ini tidak ada di course material. Silakan tanya ${who} Anda.`,
  tl: (who) => `Wala iyan sa course material. Pakitanong sa iyong ${who}.`,
  vi: (who) => `Thông tin này không có trong course material. Bạn hãy hỏi ${who} nhé.`,
};

export function notCoveredReply(language: SessionLanguage, mode: Mode): string {
  const who = mode === 'ai-led' ? 'administrator' : 'facilitator';
  return REPLY[languageInfo(language).code](who);
}

/**
 * Whether the source line says the answer rests on nothing. "Slide 2", or the title of a
 * slide, is a place rather than words that answer anything, so it counts as nothing too.
 */
export function restsOnNothing(source: string | null, titles: readonly string[] = []): boolean {
  if (source === null) return false;
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(SOURCE_LABEL.toLowerCase(), '')
      .replace(/^["'“”\s]+|["'“”.\s]+$/g, '');
  const said = plain(source);
  return (
    said === '' ||
    /^(?:none|no source|not covered|n\/a)\b/.test(said) ||
    /^slide\s+\d+$/.test(said) ||
    titles.some((title) => plain(title) === said)
  );
}

const DIGITS = /\p{Nd}+/gu;

/**
 * Every number in the text, with the English word after it where there is one. "8 people"
 * in the course says nothing about "8 characters", and in every language the trainer keeps
 * English terms in English. Digits of any script are read as the ordinary ones.
 */
function numbersIn(text: string): string[] {
  const plain = text.replace(DIGITS, (digits) =>
    [...digits]
      .map((digit) => {
        const code = digit.codePointAt(0)!;
        // Every script's ten digits run in order, and these start on a six or a zero.
        return code < 0x80 ? digit : String((code - (code < 0x0900 ? 0x0660 : 0x0966)) % 0x10);
      })
      .join(''),
  );
  return [...plain.matchAll(/(\d+)(?:\s+([a-z]+))?/gi)].map(([, number, word]) =>
    // Four digits or more name something, as ISO 27001 does, whatever word comes next.
    word && number!.length < 4 ? `${number} ${word.toLowerCase()}` : number!,
  );
}

/**
 * Holds back an explanation sentence by sentence, and ends it at the first that states a
 * number the course does not. What follows such a sentence rests on it.
 *
 * Asked for a minimum length she sometimes calls it a question about meaning, which needs
 * no source, and gives a number all the same. An explanation that quotes nothing has no
 * business with a number of its own. Sentences are what speech is made from, so holding one
 * until it is whole is not heard as a wait.
 */
export class NumberGuard {
  private held = '';
  /** Set once a sentence has been refused. Nothing after it is let through either. */
  tripped = false;
  private readonly known: Set<string>;

  constructor(material: string) {
    const numbers = numbersIn(material);
    this.known = new Set([...numbers, ...numbers.map((number) => number.split(' ')[0]!)]);
  }

  push(delta: string): string {
    this.held += delta;
    const sentences = this.held.split(/(?<=[.!?।])(?=\s)/);
    this.held = sentences.pop() ?? '';
    return this.kept(sentences);
  }

  end(): string {
    const last = this.held;
    this.held = '';
    return this.kept([last]);
  }

  private kept(sentences: string[]): string {
    let kept = '';
    for (const sentence of sentences) {
      this.tripped ||= !numbersIn(sentence).every((number) => this.known.has(number));
      if (this.tripped) break;
      kept += sentence;
    }
    return kept;
  }
}

/** Whether the source line calls the question one about meaning, with nothing to quote. */
export function isMeaning(source: string | null): boolean {
  return /^["'\s]*meaning\b/i.test(source ?? '');
}
