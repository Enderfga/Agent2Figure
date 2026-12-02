import { describe, expect, it } from 'vitest';
import { fuzzFailures, seedRange } from './routing-check.js';

describe('random specs', () => {
  it('keeps the routing guarantees on 300 random nested specs', () => {
    expect(fuzzFailures(seedRange(1, 300), false)).toEqual([]);
  }, 60_000);

  it('keeps them on specs that once broke them', () => {
    // Facing ports on one line, run tips capped by a passing connector, outline hugging, buses
    // across a group and its member, port pairs that needed trading
    expect(fuzzFailures([600, 620, 821, 1949, 2235, 3530], false)).toEqual([]);
  }, 60_000);
});
