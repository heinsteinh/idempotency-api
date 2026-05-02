import { describe, expect, it } from 'vitest';
import { hashRequestBody, stableStringify } from '../src/infrastructure/idempotency/hash.js';

describe('stableStringify', () => {
  it('produces the same string regardless of key order', () => {
    const a = stableStringify({ a: 1, b: 2, c: 3 });
    const b = stableStringify({ c: 3, b: 2, a: 1 });
    expect(a).toBe(b);
  });

  it('handles nested objects and arrays', () => {
    const a = stableStringify({ items: [{ x: 1, y: 2 }], total: 3 });
    const b = stableStringify({ total: 3, items: [{ y: 2, x: 1 }] });
    expect(a).toBe(b);
  });

  it('preserves array order (arrays are ordered data)', () => {
    expect(stableStringify([1, 2, 3])).not.toBe(stableStringify([3, 2, 1]));
  });

  it('handles primitives, null, and undefined', () => {
    expect(stableStringify(null)).toBe('null');
    expect(stableStringify(undefined)).toBe(undefined as unknown as string);
    expect(stableStringify('hello')).toBe('"hello"');
    expect(stableStringify(42)).toBe('42');
  });
});

describe('hashRequestBody', () => {
  it('returns identical hashes for semantically equal bodies', () => {
    const a = hashRequestBody({ productId: 'p-1', quantity: 2 });
    const b = hashRequestBody({ quantity: 2, productId: 'p-1' });
    expect(a).toBe(b);
  });

  it('returns different hashes when fields differ', () => {
    const a = hashRequestBody({ productId: 'p-1', quantity: 2 });
    const b = hashRequestBody({ productId: 'p-1', quantity: 3 });
    expect(a).not.toBe(b);
  });

  it('returns a 64-char hex string (sha256)', () => {
    const hash = hashRequestBody({ foo: 'bar' });
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });
});
