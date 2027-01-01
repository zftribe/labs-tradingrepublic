import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, validateDays } from "./stats-import.mjs";

const leap = { day: "2024-02-29", views: 3, visitors: 2 };
const sample = [leap, { day: "2024-02-28", views: 1, visitors: 0 }];

function fixture(t) {
  const path = join(tmpdir(), `test-${randomUUID()}.json`);
  writeFileSync(path, "\uFEFF" + JSON.stringify(sample), { flag: "wx" });
  t.after(() => unlinkSync(path));
  return path;
}

test("only completed Manila days, including leap days", () => {
  assert.throws(() => validateDays(sample, new Date("2024-02-29T15:59:59Z")), /row 1/);
  assert.deepEqual(validateDays(sample, new Date("2024-02-29T16:00:00Z")), [
    leap, { ...sample[1], visitors: 0 },
  ]);
});

test("reject duplicate days, bad totals, bad dates and extra fields before submission", () => {
  for (const rows of [null, {}, [], [null], [leap, leap]]) assert.throws(() => validateDays(rows));
  for (const extra of [{}, { slug: "story" }]) {
    assert.throws(() => validateDays([{ day: leap.day, views: 1, ...extra }]), /row 1/);
  }
  for (const change of [
    { views: -1, visitors: 0 }, { views: 2147483648 }, { views: 2.5 }, { views: "3" },
    { visitors: null }, { visitors: -1 }, { visitors: 4 }, { visitors: 1.5 }, { visitor: "extra" },
    { day: "2019-12-31" }, { day: "2023-02-29" }, { day: "2023-13-01" }, { day: "2023-1-1" },
  ]) assert.throws(() => validateDays([{ ...leap, ...change }]), /row 1/);
});

test("dry run never connects, and mode is explicit even with a valid file", async t => {
  const file = fixture(t);
  const forbidden = () => assert.fail("Unexpected database access");
  assert.match(await run([file, "--dry-run"], forbidden), /cannot check slugs.*No changes/);
  await assert.rejects(run([file], forbidden), /Usage/);
  await assert.rejects(run([file, "--apply", "--dry-run"], forbidden), /Usage/);
  await assert.rejects(run(["package.json", "--apply"], forbidden), /outside/);
});

test("one atomic RPC per batch, surface repeat refusal and reject unexpected receipts", async t => {
  const file = fixture(t);
  const calls = [];
  const connect = () => ({
    rpc(name, args) {
      calls.push([name, args]);
      return calls.length === 1 ? { data: "imported" } : { error: { message: "already imported" } };
    },
  });
  const args = [file, "--apply"];
  assert.equal(await run(args, connect), "Daily totals imported.");
  assert.deepEqual(calls, [["stats_write", { p_event: { kind: "import", days: validateDays(sample) } }]]);
  await assert.rejects(run(args, connect), /Import unconfirmed/);
  await assert.rejects(run(args, () => ({ rpc: () => ({ data: "imported", error: {} }) })), /Import unconfirmed/);
  await assert.rejects(run(args, () => ({ rpc: () => ({ data: null }) })), /Import unconfirmed/);
});

test("optional slug is part of the daily key and skipped names stay private", async t => {
  const post = { ...leap, slug: "example-post" };
  assert.deepEqual(validateDays([leap, post]), [leap, post]);
  assert.throws(() => validateDays([post, post]));
  for (const slug of ["", null, "../bad", 4]) assert.throws(() => validateDays([{ ...post, slug }]));
  const file = fixture(t);
  writeFileSync(file, JSON.stringify([leap, post]));
  const result = await run([file, "--apply"], () => ({ rpc: () => ({ data: "imported:1" }) }));
  assert.match(result, /Unknown slugs skipped: 1/);
  assert.doesNotMatch(result, /example-post/);
});
