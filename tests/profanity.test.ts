import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { removeProfanity } from '../src/shared/profanity';

test('removes common inflections, prefixes and English swear words', () => {
  for (const token of ['бля', 'БЛЯТЬ', 'блядский', 'пиздец', 'спиздил', 'нахуй', 'охуенно',
    'хуйнёй', 'хуй-то', 'ёбаный', 'ебаный', 'заебалась', 'съёбывай', 'долбоёб',
    'въебал', 'невъебенный', 'пиздатый', 'мудак', 'мудацкий', 'пидорас', 'пидор', 'бля-блядь',
    'FUCK', 'fucking', 'motherfucker', 'bullshit', 'shitty', 'assholes', 'cunts', 'dickhead']) {
    assert.equal(removeProfanity(`Это ${token} пример.`), 'Это пример.', token);
  }
});

test('removes empty quoted speech and parentheticals including their punctuation', () => {
  assert.equal(removeProfanity('Я сказал: «Блядь!» Потом тишина.'), 'Я сказал! Потом тишина.');
  assert.equal(removeProfanity('Это (блядь!) странно.'), 'Это странно.');
  assert.equal(removeProfanity('Он крикнул «блядь!» и ушёл.'), 'Он крикнул и ушёл.');
  assert.equal(removeProfanity('«Серьёзно?!» Я, блядь, читал (и запомнил!) эту фразу.'),
    '«Серьёзно?!» Я читал (и запомнил!) эту фразу.');
});

test('preserves innocent words, names and the spacing of unaffected text', () => {
  const text = '  Страхуй, подстрахуй! Бляха, бляшка, корабля, употреблять, педиатр, хлебало, ' +
    'вебинар, учебник, Хулиган. Сука родила щенков. Dick, Scunthorpe, cocktails.  ';
  assert.equal(removeProfanity(text), text);
});

test('removes interjections with their separators and empty sentences', () => {
  assert.equal(removeProfanity('Блядь, привет! Я, блядь, уже дома.'), 'Привет! Я уже дома.');
  assert.equal(removeProfanity('Ага. Блядь! Уже?!'), 'Ага. Уже?!');
  assert.equal(removeProfanity('«Блядь, хватит!»'), '«Хватит!»');
  assert.equal(removeProfanity('Это — блядь — работает.'), 'Это работает.');
  assert.equal(removeProfanity('Мы (блядь) дома.'), 'Мы дома.');
  assert.equal(removeProfanity('Я дома, блядь!'), 'Я дома!');
  assert.equal(removeProfanity('Бля, пиздец! Ёбаный нахуй.'), '');
  assert.equal(removeProfanity('Иди на хуй!'), 'Иди!');
  assert.equal(removeProfanity('На хуя?'), '');
  assert.equal(removeProfanity('Пошёл на ёбаный концерт.'), 'Пошёл на концерт.');
  assert.equal(removeProfanity('всё, сука, работает.'), 'всё работает.');
});
