import { describe, it, expect } from 'vitest';
import { resolveSize, withAnimated } from '../src/core/size.js';
import { ANIMATED_DIRECTIVE } from '../src/core/config.js';

describe('resolveSize', () => {
  it('动画时忽略所有尺寸参数', () => {
    const result = resolveSize({ size: '1024x1024', ratio: '16:9', animated: true });
    expect(result.size).toBe('');
    expect(result.ratio).toBe('');
    expect(result.note).toContain('动画 GIF');
  });

  it('显式方形尺寸直接采用，无提示', () => {
    const result = resolveSize({ size: '1024x1024' });
    expect(result.size).toBe('1024x1024');
    expect(result.ratio).toBe('');
    expect(result.note).toBe('');
  });

  it('显式非方形尺寸提示只换算比例', () => {
    const result = resolveSize({ size: '1024x1536' });
    expect(result.size).toBe('1024x1536');
    expect(result.note).toContain('最接近的 5 档比例');
    expect(result.note).toContain('不会变形');
  });

  it('auto 尺寸视为未指定', () => {
    const result = resolveSize({ size: 'auto' });
    expect(result.size).toBe('');
    expect(result.ratio).toBe('1:1');
  });

  it('不给任何参数时仍声明 1:1', () => {
    const result = resolveSize({});
    expect(result.ratio).toBe('1:1');
  });

  it('resolution 映射为方形 size 提示', () => {
    expect(resolveSize({ resolution: '1k' }).size).toBe('1024x1024');
    expect(resolveSize({ resolution: '2k' }).size).toBe('2048x2048');
    expect(resolveSize({ resolution: '4k' }).size).toBe('3840x3840');
  });

  it('未知 resolution 回落 1:1 并提示', () => {
    const result = resolveSize({ resolution: '8k' });
    expect(result.ratio).toBe('1:1');
    expect(result.note).toContain('未知 resolution');
  });

  it('非方形比例只声明比例，像素交给上游', () => {
    const result = resolveSize({ ratio: '16:9' });
    expect(result.size).toBe('');
    expect(result.ratio).toBe('16:9');
  });

  it('非方形加 resolution 时提示 resolution 被忽略', () => {
    const result = resolveSize({ ratio: '16:9', resolution: '2k' });
    expect(result.ratio).toBe('16:9');
    expect(result.note).toContain('不作用于非方形');
  });
});

describe('withAnimated', () => {
  it('animated 为真时追加指令', () => {
    const result = withAnimated('一只猫', true);
    expect(result).toContain('一只猫');
    expect(result).toContain(ANIMATED_DIRECTIVE);
  });

  it('animated 为假时原样返回', () => {
    expect(withAnimated('一只猫', false)).toBe('一只猫');
  });
});
