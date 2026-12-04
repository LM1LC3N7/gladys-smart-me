// -----------------------------------------------------------------------------
// Fake timers on a virtual clock: nothing fires by itself; `advance(ms)` moves
// the clock and runs every timer due on the way, in order, awaiting each. At
// most MAX_TIMERS per call: beyond, an error (a timer rescheduling itself
// without pace makes a test FAIL, never hang).
// -----------------------------------------------------------------------------

export const MAX_TIMERS = 2000;

export function createFakeClock(start) {
  const clock = { now: start };
  let nextId = 1;
  const pending = new Map();
  const timers = {
    setTimeout(fn, ms) {
      const id = nextId++;
      pending.set(id, { fn, at: clock.now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
  };
  async function advance(ms) {
    const target = clock.now + ms;
    for (let i = 0; ; i += 1) {
      let next;
      for (const [id, timer] of pending) {
        if (timer.at <= target && (!next || timer.at < next.timer.at)) {
          next = { id, timer };
        }
      }
      if (!next) {
        break;
      }
      if (i >= MAX_TIMERS) {
        throw new Error(
          `fake clock: more than ${MAX_TIMERS} timers in one advance (a timer without pace?)`,
        );
      }
      pending.delete(next.id);
      clock.now = Math.max(clock.now, next.timer.at);
      await next.timer.fn();
    }
    clock.now = target;
  }
  return { clock, timers, pending, advance };
}
