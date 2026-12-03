import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { SourceLineFilter } from './answer-source';
import { LANGUAGES } from './languages';
import { NumberGuard, isMeaning, notCoveredReply, restsOnNothing } from './not-covered';

describe('a number the course does not give', () => {
  const run = (material: string, pieces: string[]) => {
    const guard = new NumberGuard(material);
    return pieces.map((piece) => guard.push(piece)).join('') + guard.end();
  };

  it('ends the answer there, however it is cut up', () => {
    assert.equal(
      run('Length matters.', ['Longer is better. Use 8', ' characters. Try a phrase.']),
      'Longer is better.',
    );
    assert.equal(run('Length matters.', ['किमान ८ characters.']), '');
  });

  it('is kept when the course gives it, in any script', () => {
    assert.equal(run('Seven policies, 27001.', ['ISO 27001 applies.']), 'ISO 27001 applies.');
    assert.equal(run('Use 12 letters.', ['किमान १२ letters.']), 'किमान १२ letters.');
  });

  it('is not excused by the same number of something else', () => {
    assert.equal(run('People (8), 8 people.', ['किमान 8 characters चा असावा.']), '');
    assert.equal(
      run('Controls: 8 people.', ['There are 8 people controls.']),
      'There are 8 people controls.',
    );
  });

  it('is only looked for where nothing is quoted', () => {
    assert.equal(isMeaning('meaning'), true);
    assert.equal(isMeaning('the meaning of risk'), false);
    assert.equal(isMeaning(null), false);
  });
});

describe('an answer that rests on nothing', () => {
  it('is known from its source line', () => {
    for (const source of ['none', 'None.', '"none"', '', 'Slide 2', 'Threats and Practices']) {
      assert.equal(restsOnNothing(source, ['Threats and Practices']), true, source);
    }
  });

  it('is not confused with one that rests on something, or has no line', () => {
    for (const source of [null, 'meaning', 'portal', 'off topic', 'Length beats complexity.']) {
      assert.equal(restsOnNothing(source, ['Threats and Practices']), false, String(source));
    }
  });

  it('is known even when the line is the whole reply', () => {
    const filter = new SourceLineFilter();
    filter.push('SOURCE: none');
    filter.end();
    assert.equal(restsOnNothing(filter.source), true);
  });

  it('is replaced in every language, naming the right person', () => {
    for (const { code } of LANGUAGES) {
      assert.match(notCoveredReply(code, 'ai-led'), /administrator/);
      assert.match(notCoveredReply(code, 'trainer-led'), /facilitator/);
      assert.doesNotMatch(notCoveredReply(code, 'ai-led'), /\d/);
    }
  });

  it('is replaced by the chat route before any of it is sent', () => {
    const chat = readFileSync('src/app/api/chat/route.ts', 'utf8');
    const loop = chat.slice(chat.indexOf('for await (const chunk of result)'));
    assert.ok(loop.indexOf('restsOnNothing(') < loop.indexOf("send({ type: 'text'"));
  });
});
