import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { DEFAULT_SETTINGS } from '../src/shared/contracts';
import { formatTranscript } from '../src/shared/text-format';

test('default settings preserve the transcript verbatim', () => {
  const text = '«Блядь, привет!»  До завтра.';
  assert.equal(formatTranscript(text, DEFAULT_SETTINGS), text);
});

test('lowercase applies only to the initial letter, including inside quotes', () => {
  const options = { ...DEFAULT_SETTINGS, lowercaseStart: true };
  assert.equal(formatTranscript('— «Ёжик». Дальше.', options), '— «ёжик». Дальше.');
  assert.equal(formatTranscript('Hi, Alice.', options), 'hi, Alice.');
  assert.equal(formatTranscript('В 12 будет Оля.', options), 'в 12 будет Оля.');
  assert.equal(formatTranscript('2 SMS от Оли.', options), '2 SMS от Оли.');
});

test('omit removes one final period, including before a closing quote', () => {
  const options = { ...DEFAULT_SETTINGS, omitFinalPeriod: true };
  assert.equal(formatTranscript('Первая. Вторая.', options), 'Первая. Вторая');
  assert.equal(formatTranscript('«До завтра.»', options), '«До завтра»');
  assert.equal(formatTranscript('Он сказал „Да.“', options), 'Он сказал „Да“');
  for (const text of ['Подожди...', 'Ну…', 'Уже?!', 'Правда?', 'Договорились!', 'Версия 3.14', '']) {
    assert.equal(formatTranscript(text, options), text);
  }
});

test('all three options compose on the text remaining after filtering', () => {
  const options = { removeProfanity: true, lowercaseStart: true, omitFinalPeriod: true };
  assert.equal(formatTranscript('Блядь! Привет. Ты дома?', options), 'привет. Ты дома?');
  assert.equal(formatTranscript('Привет, блядь. До завтра.', options), 'привет. До завтра');
  assert.equal(formatTranscript('Блядь!', options), '');
});
