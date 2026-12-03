/**
 * Keeps a reply in an Indian language in that language's own letters.
 *
 * In a Marathi session the live model once wrote one word in Gurmukhi, the letters of
 * Punjabi. A voice reading Marathi cannot be relied on to say it. Unicode lays these scripts
 * out in matching blocks, so the same sound sits at the same place in each, and a stray
 * letter is moved across one at a time. That is safe on a reply still streaming in.
 *
 * Moved by sound, so the word is said about right but may not be spelled perfectly.
 * English, and every language outside India, is returned untouched.
 */

import type { SessionLanguage } from './types';

const BLOCK_SIZE = 0x80;
const BLOCKS: Partial<Record<SessionLanguage, number>> = {
  hi: 0x0900,
  mr: 0x0900,
  bn: 0x0980,
  gu: 0x0a80,
  ta: 0x0b80,
  te: 0x0c00,
  kn: 0x0c80,
  ml: 0x0d00,
};

/** Gurmukhi signs that do not sit where the other scripts have theirs. */
const TIPPI = 0x0a70;
const ADDAK = 0x0a71;
/** The full stops of Hindi, shared by the other scripts. */
const DANDAS = [0x0964, 0x0965];

export function keepToScript(text: string, language: SessionLanguage): string {
  const block = BLOCKS[language];
  if (block === undefined) return text;

  // Gurmukhi "sha" may arrive as "sa" and a dot, which means nothing in the other scripts.
  return text.replace(/ਸ਼/g, 'ਸ਼').replace(/[ऀ-ൿ]/g, (letter) => {
    const code = letter.charCodeAt(0);
    if (DANDAS.includes(code)) return letter;
    if (code >= block && code < block + BLOCK_SIZE) return letter;
    if (code === ADDAK) return '';
    const place = code === TIPPI ? 0x02 : code % BLOCK_SIZE;
    const moved = String.fromCharCode(block + place);
    // A script without this letter keeps the stray one rather than gaining a wrong one.
    return /[\p{L}\p{M}\p{N}]/u.test(moved) ? moved : letter;
  });
}
