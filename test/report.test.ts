import { describe, it, expect } from 'vitest';
import { formatReport, type BatchResult } from '../src/core/report.js';

function makeBatch(overrides: Partial<BatchResult> = {}): BatchResult {
  return {
    results: [
      {
        index: 0,
        ok: true,
        route: 'generate',
        dir: '/out',
        files: [{ path: '/out/a.png', width: 1024, height: 1024, bytes: 1024 * 1024 }],
        ms: 1500,
      },
    ],
    concurrency: 3,
    gate: 4,
    ms: 1500,
    jobs: [{ model: 'auto' }],
    ...overrides,
  };
}

describe('formatReport', () => {
  it('汇总行含成功率与耗时', () => {
    const text = formatReport(makeBatch());
    expect(text).toContain('1/1 ok');
    expect(text).toContain('1.5s');
  });

  it('闸门小于池时标注 gate', () => {
    const text = formatReport(makeBatch({ concurrency: 6, gate: 4 }));
    expect(text).toContain('6(gate 4)');
  });

  it('闸门不小于池时不标 gate', () => {
    const text = formatReport(makeBatch({ concurrency: 3, gate: 4 }));
    expect(text).not.toContain('gate');
  });

  it('所有任务同目录时给出 out 行', () => {
    const text = formatReport(makeBatch());
    expect(text).toContain('out  /out');
  });

  it('失败任务出现在表格里并给出提示', () => {
    const batch = makeBatch({
      results: [
        {
          index: 0,
          ok: false,
          route: 'generate',
          dir: '/out',
          error: '上游超时',
          ms: 60000,
        },
      ],
    });
    const text = formatReport(batch);
    expect(text).toContain('FAIL');
    expect(text).toContain('上游超时');
    expect(text).toContain('1 个任务失败');
  });

  it('多行错误被压成一行', () => {
    const batch = makeBatch({
      results: [
        {
          index: 0,
          ok: false,
          route: 'generate',
          dir: '/out',
          error: 'line1\nline2\nline3',
          ms: 100,
        },
      ],
    });
    const text = formatReport(batch);
    expect(text).toContain('line1 line2 line3');
  });

  it('成功时给出 markdown 引用与 paths', () => {
    const text = formatReport(makeBatch());
    expect(text).toContain('markdown:');
    expect(text).toContain('![a.png](</out/a.png>)');
    expect(text).toContain('paths:');
  });

  it('反斜杠路径转正斜杠', () => {
    const batch = makeBatch({
      results: [
        {
          index: 0,
          ok: true,
          route: 'generate',
          dir: 'D:\\out',
          files: [{ path: 'D:\\out\\a.png', width: 10, height: 10, bytes: 100 }],
          ms: 100,
        },
      ],
    });
    const text = formatReport(batch);
    expect(text).toContain('/out/a.png');
    expect(text).not.toContain('\\');
  });

  it('动画文件带帧数', () => {
    const batch = makeBatch({
      results: [
        {
          index: 0,
          ok: true,
          route: 'generate',
          dir: '/out',
          files: [
            { path: '/out/a.gif', width: 300, height: 300, bytes: 100, animated: true, frames: 11 },
          ],
          ms: 100,
        },
      ],
    });
    const text = formatReport(batch);
    expect(text).toContain('11f');
  });

  it('多目录时提示注意路径', () => {
    const batch = makeBatch({
      results: [
        { index: 0, ok: true, route: 'generate', dir: '/a', files: [{ path: '/a/1.png' }], ms: 1 },
        { index: 1, ok: true, route: 'generate', dir: '/b', files: [{ path: '/b/2.png' }], ms: 1 },
      ],
    });
    const text = formatReport(batch);
    expect(text).toContain('多组落在不同目录');
  });
});
