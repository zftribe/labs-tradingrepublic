import test from "node:test";
import { smallTargets, verifyLandings } from "./capture-release.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = file => readFileSync(file, "utf8");
const capture = read("scripts/capture-release.mjs");
const layout = read("app/layout.tsx");

test("F1 capture never changes image loading before hydration", () => {
  assert.doesNotMatch(capture, /\.loading\s*=(?!=)/);
  assert.match(read("components/site-header.tsx"), /loading="eager"/);
});

test("F2 development excludes analytics and failed requests print their URL", () => {
  assert.match(layout, /NODE_ENV === "production" && <Analytics/);
  assert.match(capture, /"requestfailed"[\s\S]{0,180}request\.url\(\)/);
});

test("F3 capture rejects small targets and exercises chart keys", () => {
  const short = { width: 44, height: 43 };
  const narrow = { width: 43, height: 44 };
  const bar = { width: 4, height: 189, chartRow: 189 };
  const badRow = { ...bar, chartRow: 43 };
  const targets = [short, narrow, bar, badRow, { width: 44, height: 44 }];
  for (const width of [360, 820]) assert.deepEqual(smallTargets(width, targets), [short, narrow, badRow]);
  assert.deepEqual(smallTargets(1280, targets), []);
  assert.match(capture, /if \(small\.length\) errors\.push/);
  for (const key of ["ArrowRight", "ArrowLeft"]) assert.ok(capture.includes(key));
});

test("F4 public picture refusal is checked once, after autosave, without a toast", () => {
  const sentence = "This post has public pictures. Create a members draft and upload the pictures privately.";
  assert.ok(read("supabase/migrations/0006_research.sql").includes(sentence));
  assert.ok(capture.includes(sentence));
  assert.ok(capture.includes('choice.selectOption("members")'));
  assert.ok(capture.includes("[data-sonner-toast]"));
  assert.match(layout, /position="bottom-center"/);
});

test("F5 checks record both real membership landings before success", () => {
  const phone = { width: 360, url: "https://www.tradingrepublic.io/#membership", status: 200 };
  const desktop = { ...phone, width: 1280 };
  assert.throws(() => verifyLandings([]));
  assert.throws(() => verifyLandings([phone]));
  assert.throws(() => verifyLandings([phone, { ...desktop, status: 302 }]));
  assert.throws(() => verifyLandings([phone, { ...desktop, url: "https://www.tradingrepublic.io/" }]));
  verifyLandings([phone, desktop]);
  assert.ok(capture.includes("verifyLandings(landings);"));
  assert.ok(capture.includes("assert.equal(popup.url(), membership)"));
  assert.ok(capture.includes("maxRedirects: 0"));
});
