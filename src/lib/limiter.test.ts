import assert from "node:assert/strict";
import { test } from "node:test";
import { createLimiter, runLimited } from "./limiter.ts";

const tick = () => new Promise((r) => setTimeout(r, 1));

test("never runs more than max calls at once, and runs them all", async () => {
  const l = createLimiter(4);
  let running = 0;
  let peak = 0;
  const order: number[] = [];
  const calls = Array.from({ length: 12 }, (_, i) =>
    runLimited(l, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await tick();
      await tick();
      running -= 1;
      order.push(i);
      return i * 2;
    }),
  );
  const results = await Promise.all(calls);
  assert.equal(peak, 4);
  assert.deepEqual(results, Array.from({ length: 12 }, (_, i) => i * 2));
  assert.equal(order.length, 12);
  assert.equal(l.active, 0);
  assert.equal(l.waiting.length, 0);
});

test("a failing call frees its slot and passes its error on", async () => {
  const l = createLimiter(1);
  const failed = runLimited(l, async () => {
    await tick();
    throw new Error("boom");
  });
  const next = runLimited(l, async () => "ok");
  await assert.rejects(failed, /boom/);
  assert.equal(await next, "ok");
  assert.equal(l.active, 0);
});

test("unlimited by default", async () => {
  const l = createLimiter();
  let running = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 20 }, () =>
      runLimited(l, async () => {
        running += 1;
        peak = Math.max(peak, running);
        await tick();
        running -= 1;
      }),
    ),
  );
  assert.equal(peak, 20);
});
