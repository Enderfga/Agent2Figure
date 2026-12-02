import { describe, expect, it } from 'vitest';
import { fuzzFailures, seedRange } from './routing-check.js';

describe('random specs with forced port sides', () => {
  it('keeps the geometric guarantees on 200 specs', () => {
    expect(fuzzFailures(seedRange(1000, 200), true)).toEqual([]);
  }, 60_000);

  it('keeps them on specs that once broke them', () => {
    expect(fuzzFailures([1136, 1298, 1299, 1612, 1947], true)).toEqual([]);
  }, 60_000);
});
