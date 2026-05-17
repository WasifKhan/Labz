// Pronunciation hints for spoken output only. These helpers must not
// mutate rendered text; they only shape what TTS engines receive.

const WASIF_SPOKEN_FORM = "Wa-sif";
const WASIF_NAME_RE = /\bWasif\b/gi;

export function applyPronunciationHintsForSpeech(text: string): string {
  return text.replace(WASIF_NAME_RE, (match, offset: number, full: string) => {
    if (tokenAround(full, offset, offset + match.length).includes("@")) {
      return match;
    }
    return WASIF_SPOKEN_FORM;
  });
}

function tokenAround(text: string, start: number, end: number): string {
  let tokenStart = start;
  while (tokenStart > 0 && !/\s/.test(text[tokenStart - 1]!)) tokenStart--;
  let tokenEnd = end;
  while (tokenEnd < text.length && !/\s/.test(text[tokenEnd]!)) tokenEnd++;
  return text.slice(tokenStart, tokenEnd);
}
