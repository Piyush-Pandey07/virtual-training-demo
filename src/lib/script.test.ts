import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { keepToScript } from './script';

/** Built from code points, so the test says exactly which letters it means. */
const at = (block: number, ...places: number[]) =>
  String.fromCharCode(...places.map((place) => block + place));
const DEVANAGARI = 0x0900;
const GURMUKHI = 0x0a00;

describe('a stray letter from another Indian script', () => {
  it('is moved into Devanagari in a Marathi session', () => {
    // The word heard in the UAT run: sa, pa, sha, tta.
    const word = [0x38, 0x2a, 0x36, 0x1f];
    assert.equal(
      keepToScript(`X ${at(GURMUKHI, ...word)} Y?`, 'mr'),
      `X ${at(DEVANAGARI, ...word)} Y?`,
    );
  });

  it('reads sha the same when written as sa and a dot', () => {
    assert.equal(keepToScript(at(GURMUKHI, 0x38, 0x3c), 'hi'), at(DEVANAGARI, 0x36));
  });

  it('handles the Gurmukhi signs with no match', () => {
    assert.equal(keepToScript(at(GURMUKHI, 0x15, 0x70), 'mr'), at(DEVANAGARI, 0x15, 0x02));
    assert.equal(keepToScript(at(GURMUKHI, 0x71), 'mr'), '');
  });

  it('keeps a letter the target script does not have', () => {
    // Tamil has no "kha".
    assert.equal(keepToScript(at(DEVANAGARI, 0x16), 'ta'), at(DEVANAGARI, 0x16));
  });

  it('leaves correct text, English words and full stops alone', () => {
    const marathi = 'हे policy मध्ये स्पष्ट आहे. ठीक आहे।';
    assert.equal(keepToScript(marathi, 'mr'), marathi);
    assert.equal(keepToScript('।', 'bn'), '।');
    assert.equal(keepToScript(marathi, 'en'), marathi);
  });

  it('is applied before a reply is sent or recorded', () => {
    const chat = readFileSync('src/app/api/chat/route.ts', 'utf8');
    assert.equal((chat.match(/keepToScript\(/g) ?? []).length, 2);
  });
});
