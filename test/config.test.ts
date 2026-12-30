import { describe, it, expect } from 'vitest';
import { Config } from '../src/index.js';

describe('Config 数值下限', () => {
  it('默认值完整解析', () => {
    const config = Config({});
    expect(config.maxGlobalConcurrency).toBe(4);
    expect(config.timeoutMs).toBe(600_000);
    expect(config.maxRetries).toBe(2);
    expect(config.retryBaseMs).toBe(5_000);
    expect(config.maxReferenceBytes).toBe(30 * 1024 * 1024);
    expect(config.maxRequestBytes).toBe(48 * 1024 * 1024);
  });

  it.each([
    ['maxGlobalConcurrency', 0],
    ['timeoutMs', 0],
    ['maxRetries', -1],
    ['retryBaseMs', -1],
    ['maxReferenceBytes', 0],
    ['maxRequestBytes', 0],
  ] as const)('拒绝 %s = %d', (key, value) => {
    expect(() => Config({ [key]: value })).toThrow();
  });

  it.each([
    ['maxGlobalConcurrency', 1.5],
    ['timeoutMs', 1500.5],
    ['maxRetries', 0.5],
    ['retryBaseMs', 0.5],
    ['maxReferenceBytes', 1.5],
    ['maxRequestBytes', 1.5],
  ] as const)('拒绝小数值 %s = %d', (key, value) => {
    expect(() => Config({ [key]: value })).toThrow();
  });
});
