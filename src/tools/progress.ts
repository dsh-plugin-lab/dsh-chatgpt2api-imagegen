// progress.ts — 进度行格式化（纯函数）。
//
// 职责：
// - 把进度状态格式化成单行字符串
// - 单行替换语义（不是追加）
// - 并发时不锁定「当前组」，报在途数 + 下一组

export interface ProgressState {
  totalGroups: number;
  completedGroups: number;
  succeeded: number;
  failed: number;
  inFlight: number;
  nextGroupIndex?: number;
  nextGroupTotal?: number;
}

export function formatProgress(state: ProgressState): string {
  const {
    totalGroups,
    completedGroups,
    succeeded,
    failed,
    inFlight,
    nextGroupIndex,
    nextGroupTotal,
  } = state;

  const groupPart = `[${completedGroups}/${totalGroups}]`;
  const countPart = `✓${succeeded} ✗${failed} ⏳${inFlight}`;
  const nextPart =
    nextGroupIndex !== undefined && nextGroupTotal !== undefined
      ? ` — next: group ${nextGroupIndex + 1} (${nextGroupTotal} images)`
      : '';

  return `${groupPart} ${countPart}${nextPart}`;
}
