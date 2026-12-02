import assert from "node:assert/strict";
import { test } from "node:test";
import { canResend, isStatementTimeout, retryOnStatementTimeout } from "./db-retry.ts";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const timeout = () => json(500, { code: "57014", message: "canceling statement due to statement timeout" });

test("recognises the database's statement timeout, and nothing else", async () => {
  assert.equal(await isStatementTimeout(timeout()), true);
  assert.equal(await isStatementTimeout(json(500, { code: "42P01", message: "relation does not exist" })), false);
  assert.equal(await isStatementTimeout(json(503, { code: "57014" })), true);
  assert.equal(await isStatementTimeout(json(400, { code: "PGRST100", message: "bad filter" })), false);
  assert.equal(await isStatementTimeout(json(200, [{ id: 1 }])), false);
  assert.equal(await isStatementTimeout(new Response("Bad gateway", { status: 502 })), false);
});

test("a timed-out query is asked once more, and the second answer is returned", async () => {
  let calls = 0;
  let retried = 0;
  const res = await retryOnStatementTimeout(
    async () => (++calls === 1 ? timeout() : json(200, [{ ok: true }])),
    () => retried++,
    1,
  );
  assert.equal(calls, 2);
  assert.equal(retried, 1);
  assert.deepEqual(await res.json(), [{ ok: true }]);
});

test("only one retry: a second timeout is passed on", async () => {
  let calls = 0;
  const res = await retryOnStatementTimeout(async () => (calls++, timeout()), undefined, 1);
  assert.equal(calls, 2);
  assert.equal(await isStatementTimeout(res), true);
});

test("good answers and other errors are not retried, and their body can still be read", async () => {
  let calls = 0;
  const ok = await retryOnStatementTimeout(async () => (calls++, json(200, [1, 2])), undefined, 1);
  assert.deepEqual(await ok.json(), [1, 2]);
  const bad = await retryOnStatementTimeout(async () => (calls++, json(500, { code: "XX000" })), undefined, 1);
  assert.deepEqual(await bad.json(), { code: "XX000" });
  assert.equal(calls, 2);
});

test("only bodies that can be sent twice are retried", () => {
  assert.equal(canResend(undefined), true);
  assert.equal(canResend({ method: "GET" }), true);
  assert.equal(canResend({ method: "POST", body: '{"p_days":35}' }), true);
  assert.equal(canResend({ method: "POST", body: new ReadableStream() }), false);
});
