// Match whole words. Prefixes are explicit so that e.g. «страхуй» and «вебинар» survive.
const profanity = [
  /^бля(?:д[а-яё]*|ть)?$/u,
  /^(?:а|о|на|ни|не|по|до|за|от|раз|при|с)?ху(?:й|е|ё|и|я|ю)[а-яё]*$/u,
  /^хули$/u,
  /^(?:в|вы|до|за|из|на|о|от|пере|по|под|при|про|раз|рас|с|у)?пиз(?:д|ж)[а-яё]*$/u,
  /^(?:въ|невъ|вы|до|за|изъ|на|объ|отъ|пере|по|подъ|при|про|разъ|съ|у|долбо|долба|мозго)?[её]б[а-яё]*$/u,
  /^муда(?:к|ч|цк)[а-яё]*$/u,
  /^пид(?:ор|арас)[а-яё]*$/u,
  /^(?:mother)?fuck(?:s|ed|ers?|ing|ups?|heads?)?$/u,
  /^(?:bull|horse|dog|bat)?shit(?:s|ty|tier|tiest|ting|ted|heads?)?$/u,
  /^(?:asshole|arsehole|cunt|dickhead)s?$/u,
];

// Mark the initial case so the first surviving word can inherit sentence capitalization.
function marker(token: string): string {
  return /^\p{Lu}/u.test(token) ? '\x01' : '\0';
}

const word = /[\p{L}\p{M}\p{N}_]+(?:[-'’][\p{L}\p{M}\p{N}_]+)*/gu;
const phrases = /(?<![\p{L}\p{N}_-])(?:(?:ни|до)\s+хуя|на\s+ху[йя]|по\s+хую|к\s+хуям|в\s+пизду)(?![\p{L}\p{N}_-])/giu;

function isSwearWord(part: string): boolean {
  return profanity.some(pattern => pattern.test(part));
}

function markProfanity(text: string): string {
  const words = text.replace(phrases, marker);
  return words.replace(word, (token, offset: number) => {
    const normalized = token.toLowerCase().replace(/-(?:то|ка|таки)$/u, '');
    // «Сука» also means a female dog. Only filter it as a separate interjection.
    if (normalized === 'сука' && /(?:^|[,;:.!?…—«(])\s*$/u.test(words.slice(0, offset))
      && /^\s*(?:[,;:.!?…—»)]|$)/u.test(words.slice(offset + token.length))) return marker(token);
    return normalized.split('-').every(isSwearWord) ? marker(token) : token;
  });
}

function cleanSentence(sentence: string): string {
  if (!/[\0\x01]/u.test(sentence)) return sentence;
  if (!/[\p{L}\p{N}\p{S}]/u.test(sentence)) return '';
  const indent = /^\s*/u.exec(sentence)![0];
  const body = sentence.slice(indent.length);
  const leadingCapitalRemoved = /^[^\p{L}\p{N}\0\x01]*\x01/u.test(body);
  const grouped = body.replace(/\x01/gu, '\0')
    .replace(/\0(?:[\s,;:—–-]*\0)+/gu, '\0')
    .replace(/[—–]\s*\0\s*[—–]/gu, '\0')
    .replace(/^\0[\s,;:—–-]*/u, '')
    .replace(/[\s,;:—–-]*\0(?=[.!?…»”"'’)\]]*\s*$)/u, '');
  let result = grouped.replace(/\s*(?:,\s*)?\0(?:\s*,)?\s*/gu, (match, offset: number) => {
    const left = grouped[offset - 1];
    const right = grouped[offset + match.length];
    if (!left || !right || /[«“„"(\[]/u.test(left) || /[.,:;?!…»”")\]]/u.test(right)) return '';
    return ' ';
  });
  if (leadingCapitalRemoved) {
    result = result.replace(/^([^\p{L}\p{N}]*)(\p{Ll})/u, (_, prefix, first: string) => prefix + first.toUpperCase());
  }
  return indent + result;
}

export function removeProfanity(text: string): string {
  const marked = markProfanity(text);
  if (marked === text) return text;
  // Drop punctuation inside a removed aside. A quote may also end its surrounding sentence.
  const unwrapped = marked.replace(/\([^()\r\n]*\)|«[^«»\r\n]*»|“[^“”\r\n]*”|„[^„“\r\n]*“|"[^"\r\n]*"/gu, (span, offset: number) => {
    const firstMarker = /[\0\x01]/u.exec(span);
    if (!firstMarker || /[\p{L}\p{N}\p{S}]/u.test(span)) return span;
    const following = marked.slice(offset + span.length);
    const endsSentence = span[0] !== '(' && /^\s*(?:\p{Lu}|$)/u.test(following);
    const terminal = endsSentence && /[.!?…]+(?=\s*.$)/u.exec(span);
    return firstMarker[0] + (terminal ? terminal[0] : '');
  });
  // Keep sentence boundaries so an entirely removed exclamation takes its own punctuation with it.
  return unwrapped.replace(/[^.!?…\r\n]+(?:[.!?…]+[»”"'’)\]]*)?/gu, cleanSentence).trim();
}
