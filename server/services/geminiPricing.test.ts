import { describe, it, expect } from 'vitest';
import { billableOutputTokens, computeLiveCostUsd, computeTextCostUsd } from './geminiPricing';

describe('computeTextCostUsd', () => {
  const M = 1_000_000;

  it('uses introductory 3.8 Flash rates until the end of 2026', () => {
    expect(computeTextCostUsd('gemini-3.8-flash', M, M, new Date('2027-01-01T07:59:59Z'))).toBeCloseTo(4.5);
  });

  it('uses full 3.8 Flash rates from January 1, 2027', () => {
    expect(computeTextCostUsd('gemini-3.8-flash', M, M, new Date('2027-01-01T08:00:00Z'))).toBeCloseTo(9);
  });

  it('keeps 2.5 Flash rates for features still on that model', () => {
    expect(computeTextCostUsd('gemini-2.5-flash', M, M)).toBeCloseTo(2.8);
  });
});

describe('computeLiveCostUsd', () => {
  it('prices tokens without a breakdown as audio', () => {
    expect(computeLiveCostUsd({ promptTokenCount: 1000, responseTokenCount: 500 })).toBeCloseTo(0.009);
  });

  it('prices text input and thinking at the text rates', () => {
    const cost = computeLiveCostUsd({
      promptTokenCount: 1000,
      promptTokensDetails: [{ modality: 'TEXT', tokenCount: 400 }, { modality: 'AUDIO', tokenCount: 600 }],
      responseTokenCount: 500,
      responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 500 }],
      thoughtsTokenCount: 100,
    });
    expect(cost).toBeCloseTo((400 * 0.75 + 600 * 3 + 100 * 4.5 + 500 * 12) / 1_000_000, 10);
  });
});

describe('billableOutputTokens', () => {
  it('reads Live API output', () => {
    expect(billableOutputTokens({ responseTokenCount: 120 })).toBe(120);
  });

  it('adds thinking tokens to generateContent output', () => {
    expect(billableOutputTokens({ candidatesTokenCount: 100, thoughtsTokenCount: 40 })).toBe(140);
  });

  it('returns 0 when usage is missing', () => {
    expect(billableOutputTokens(undefined)).toBe(0);
  });
});
