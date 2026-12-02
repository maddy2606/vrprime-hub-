import assert from "node:assert/strict";
import { test } from "node:test";
import { clearShortCache, isErrorResult, shortCache, shortCacheSize } from "./short-cache.ts";

test("a second call within the lifetime gets the stored promise, after it loads again", async () => {
  clearShortCache();
  let t = 1000;
  let calls = 0;
  const load = () => Promise.resolve(++calls);
  assert.equal(await shortCache("u1:f:[]", 30_000, load, () => t), 1);
  t += 29_999;
  assert.equal(await shortCache("u1:f:[]", 30_000, load, () => t), 1);
  t += 1;
  assert.equal(await shortCache("u1:f:[]", 30_000, load, () => t), 2);
});

test("different keys (another user) never share a result", async () => {
  clearShortCache();
  assert.equal(await shortCache("u1:f:[]", 30_000, () => Promise.resolve("one")), "one");
  assert.equal(await shortCache("u2:f:[]", 30_000, () => Promise.resolve("two")), "two");
});

test("a rejected load is removed at once, so the next call tries again", async () => {
  clearShortCache();
  await assert.rejects(shortCache("u1:bad:[]", 30_000, () => Promise.reject(new Error("down"))));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(shortCacheSize(), 0);
  assert.equal(await shortCache("u1:bad:[]", 30_000, () => Promise.resolve("ok")), "ok");
});

test("an answer carrying a database error is not kept, so Try again asks the database again", async () => {
  clearShortCache();
  const failed = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
  assert.deepEqual(await shortCache("u1:rpc:[]", 30_000, () => Promise.resolve(failed)), failed);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(shortCacheSize(), 0);
  const good = { data: [1], error: null };
  assert.deepEqual(await shortCache("u1:rpc:[]", 30_000, () => Promise.resolve(good)), good);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(shortCacheSize(), 1);
  // A good answer is kept as before.
  assert.deepEqual(await shortCache("u1:rpc:[]", 30_000, () => Promise.resolve({ data: [2], error: null })), good);
});

test("isErrorResult: only a non-empty error counts", () => {
  assert.equal(isErrorResult({ data: null, error: { message: "x" } }), true);
  assert.equal(isErrorResult({ data: [], error: null }), false);
  assert.equal(isErrorResult({ error: undefined }), false);
  assert.equal(isErrorResult([1, 2]), false);
  assert.equal(isErrorResult(null), false);
  assert.equal(isErrorResult("text"), false);
});

test("never holds more than 500 keys, dropping the oldest", async () => {
  clearShortCache();
  for (let i = 0; i < 520; i++) await shortCache(`k${i}`, 30_000, () => Promise.resolve(i));
  assert.equal(shortCacheSize(), 500);
  let called = false;
  await shortCache("k0", 30_000, () => {
    called = true;
    return Promise.resolve(0);
  });
  assert.equal(called, true, "the oldest key was dropped");
});

test("clearShortCache forgets everything", async () => {
  await shortCache("x", 30_000, () => Promise.resolve(1));
  clearShortCache();
  assert.equal(shortCacheSize(), 0);
});
