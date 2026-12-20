import { describe, expect, it } from 'vitest';
import { splitSpeechClauses } from './speechClauses.js';

describe('splitSpeechClauses', () => {
  it('keeps short sentences intact and splits long text at sentence/clause boundaries', () => {
    expect(splitSpeechClauses('')).toEqual([]);
    expect(splitSpeechClauses('Hello, we can ship Friday.')).toEqual(['Hello, we can ship Friday.']);

    const long =
      'Thank you for the question about our third quarter rollout. We can confirm the budget is $45,000 for phase one, and the initial demo ships on October 15 at 10:30 AM; the remaining modules follow next week.';
    const clauses = splitSpeechClauses(long, 95);
    expect(clauses.length).toBeGreaterThanOrEqual(2);
    expect(clauses.join(' ')).toBe(long);
    expect(clauses.some((c) => c.includes('$45,000'))).toBe(true);
    expect(clauses.some((c) => c.includes('10:30'))).toBe(true);
  });

  it('never breaks decimal numbers or titles mid-token', () => {
    const text = 'Dr. Patel confirmed version 2.5 reduces latency by 34.8% across every customer site in the pilot.';
    const clauses = splitSpeechClauses(text, 70);
    expect(clauses.some((c) => c.includes('2.5'))).toBe(true);
    expect(clauses.some((c) => c.includes('34.8%'))).toBe(true);
    expect(clauses.every((c) => c.length <= 70)).toBe(true);
  });
});
