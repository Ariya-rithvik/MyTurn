/**
 * Clause-level speech chunker designed for low-latency gapless playback.
 * Never splits decimals (45.5), formatted numbers (45,000), or clock times (10:30).
 */
export function splitSpeechClauses(text: string, maxChars = 115): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const hardSplit = (input: string, pattern: RegExp): string[] => {
    const out: string[] = [];
    let cursor = 0;
    for (const match of input.matchAll(pattern)) {
      const end = (match.index ?? 0) + match[0].length;
      const part = input.slice(cursor, end).trim();
      if (part) out.push(part);
      cursor = end;
    }
    const tail = input.slice(cursor).trim();
    if (tail) out.push(tail);
    return out;
  };

  // Level 1: sentence boundaries (. ! ? followed by whitespace, not inside decimals or Dr./Mr.)
  const sentences = hardSplit(clean, /(?<!\b(?:Mr|Mrs|Ms|Dr|St|vs|etc))(?<!\d)[.!?]+["')\]]*\s+/gi);
  const refined: string[] = [];

  for (const sentence of sentences) {
    if (sentence.length <= maxChars) {
      refined.push(sentence);
      continue;
    }
    // Level 2: semicolons, colons (not times like 10:30), em-dashes
    const minor = hardSplit(sentence, /(?:[;—]|(?<!\d):(?!\d))\s+/g);
    for (const piece of minor) {
      if (piece.length <= maxChars) {
        refined.push(piece);
        continue;
      }
      // Level 3: commas (not thousands separators like 45,000)
      const commaParts = hardSplit(piece, /(?<!\d),\s+|,\s+(?!\d)/g);
      for (const clause of commaParts) {
        if (clause.length <= maxChars) {
          refined.push(clause);
          continue;
        }
        // Level 4: word boundary fallback
        let remaining = clause;
        while (remaining.length > maxChars) {
          const idx = remaining.lastIndexOf(' ', maxChars);
          const cut = idx > 12 ? idx : maxChars;
          const head = remaining.slice(0, cut).trim();
          if (head) refined.push(head);
          remaining = remaining.slice(cut).trim();
        }
        if (remaining) refined.push(remaining);
      }
    }
  }

  // Merge adjacent very short fragments (e.g. "Yes,") so TTS prosody stays natural.
  const merged: string[] = [];
  for (const chunk of refined) {
    const prev = merged.at(-1);
    if (prev && prev.length < 28 && prev.length + 1 + chunk.length <= maxChars) {
      merged[merged.length - 1] = `${prev} ${chunk}`;
    } else {
      merged.push(chunk);
    }
  }
  return merged;
}
