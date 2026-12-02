import { afterEach, describe, expect, it } from 'vitest';
import { cursorState } from './cursor';

describe('cursorState.subscribeGround', () => {
  afterEach(() => {
    cursorState.reset();
  });

  it('does not invoke a sibling listener unsubscribed earlier in the same notification wave', () => {
    const calls: string[] = [];
    let unsubB: () => void = () => undefined;
    const unsubA = cursorState.subscribeGround(() => {
      calls.push('A');
      unsubB();
    });
    unsubB = cursorState.subscribeGround(() => {
      calls.push('B');
    });
    const unsubC = cursorState.subscribeGround(() => {
      calls.push('C');
    });

    cursorState.setGround({ x: 4, y: 8 });
    expect(calls).toEqual(['A', 'C']);

    unsubA();
    unsubB();
    unsubC();
  });

  it('tracks shift state transitions and notifies subscribers until reset', () => {
    let calls = 0;
    const unsub = cursorState.subscribeGround(() => {
      calls += 1;
    });
    expect(cursorState.shift()).toBe(false);
    cursorState.setShift(true);
    expect(cursorState.shift()).toBe(true);
    expect(calls).toBe(1);
    cursorState.setShift(true);
    expect(calls).toBe(1);
    cursorState.reset();
    expect(cursorState.shift()).toBe(false);
    expect(calls).toBe(2);
    unsub();
  });
});

describe('cursorState.subscribeScreen', () => {
  afterEach(() => {
    cursorState.reset();
  });

  it('notifies on screen coordinate changes, skips duplicates, and replaces snapshot reference cleanly', () => {
    let calls = 0;
    const unsub = cursorState.subscribeScreen(() => {
      calls += 1;
    });
    const initialRef = cursorState.screen();
    cursorState.setScreen(0, 0);
    expect(calls).toBe(0);
    expect(cursorState.screen()).toBe(initialRef);

    cursorState.setScreen(120, 240);
    expect(calls).toBe(1);
    const updatedRef = cursorState.screen();
    expect(updatedRef).not.toBe(initialRef);
    expect(updatedRef).toEqual({ x: 120, y: 240 });

    cursorState.setScreen(120, 240);
    expect(calls).toBe(1);

    cursorState.reset();
    expect(calls).toBe(2);
    expect(cursorState.screen()).toEqual({ x: 0, y: 0 });
    unsub();
  });
});
