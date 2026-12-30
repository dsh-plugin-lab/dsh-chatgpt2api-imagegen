import { describe, it, expect } from 'vitest';
import { createState } from '../src/state.js';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

describe('state gate', () => {
  it('超过 maxConcurrency 后排队，release 转交名额', async () => {
    const state = createState({ maxConcurrency: 1 });
    await state.gate.acquire();

    let secondGranted = false;
    const second = state.gate.acquire().then(() => {
      secondGranted = true;
    });
    await tick();
    expect(secondGranted).toBe(false);

    state.gate.release();
    await second;
    expect(secondGranted).toBe(true);
  });

  it('多余的 release 不会把 inFlight 减成负数', async () => {
    const state = createState({ maxConcurrency: 1 });
    state.gate.release();
    state.gate.release();

    await state.gate.acquire();
    let secondGranted = false;
    const second = state.gate.acquire().then(() => {
      secondGranted = true;
    });
    await tick();
    expect(secondGranted).toBe(false);

    state.gate.release();
    await second;
    expect(secondGranted).toBe(true);
  });

  it('dispose 后拒绝等待者与新的 acquire，release 不再放行', async () => {
    const state = createState({ maxConcurrency: 1 });
    await state.gate.acquire();
    const queued = state.gate.acquire();
    const queuedResult = queued.then(
      () => 'resolved',
      (error: Error) => `rejected:${error.message}`,
    );

    state.dispose();
    expect(await queuedResult).toBe('rejected:state disposed');
    await expect(state.gate.acquire()).rejects.toThrow('state disposed');

    state.gate.release();
    await expect(state.gate.acquire()).rejects.toThrow('state disposed');
  });

  it('dispose 会 abort 已登记的在途 controller 并清空表', () => {
    const state = createState({ maxConcurrency: 2 });
    const controller = new AbortController();
    state.abortControllers.set('call-1', controller);

    state.dispose();

    expect(controller.signal.aborted).toBe(true);
    expect(controller.signal.reason).toBe('state disposed');
    expect(state.abortControllers.size).toBe(0);
  });

  it('非正 maxConcurrency 被钳到 1，不会永久挂起', async () => {
    const state = createState({ maxConcurrency: 0 });
    await state.gate.acquire();

    let secondGranted = false;
    const second = state.gate.acquire().then(() => {
      secondGranted = true;
    });
    await tick();
    expect(secondGranted).toBe(false);

    state.gate.release();
    await second;
    expect(secondGranted).toBe(true);
  });
});
