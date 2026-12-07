import type { Settings } from './contracts';
import { removeProfanity } from './profanity';

type TextOptions = Pick<Settings, 'removeProfanity' | 'lowercaseStart' | 'omitFinalPeriod'>;

export function formatTranscript(text: string, options: TextOptions): string {
  let result = options.removeProfanity ? removeProfanity(text) : text;
  if (options.lowercaseStart) {
    // Allow opening quotes or a dash. A number already counts as the start.
    result = result.replace(/^([^\p{L}\p{N}]*)(\p{Lu})/u,
      (_, prefix: string, letter: string) => prefix + letter.toLowerCase());
  }
  if (options.omitFinalPeriod) {
    // A single final stop may be inside closing quotes or brackets. Keep ellipses.
    result = result.replace(/(?<!\.)\.(?=[\p{Pe}\p{Pf}"'“‘]*\s*$)/u, '');
  }
  return result;
}
