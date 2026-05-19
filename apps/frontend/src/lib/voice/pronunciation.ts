// Pronunciation hints for spoken output only. These helpers must not
// mutate rendered text; they only shape what TTS engines receive.

const LABEEB_SPOKEN_FORM = "La-beeb";
const LABEEB_NAME_RE = /\bLabeeb\b/gi;

export function applyPronunciationHintsForSpeech(text: string): string {
  return text.replace(LABEEB_NAME_RE, (match, offset: number, full: string) => {
    if (tokenAround(full, offset, offset + match.length).includes("@")) {
      return match;
    }
    return LABEEB_SPOKEN_FORM;
  });
}

function tokenAround(text: string, start: number, end: number): string {
  let tokenStart = start;
  while (tokenStart > 0 && !/\s/.test(text[tokenStart - 1]!)) tokenStart--;
  let tokenEnd = end;
  while (tokenEnd < text.length && !/\s/.test(text[tokenEnd]!)) tokenEnd++;
  return text.slice(tokenStart, tokenEnd);
}
