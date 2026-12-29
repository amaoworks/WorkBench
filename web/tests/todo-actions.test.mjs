import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyTaskDraft, formatSnoozeTime, quickTaskErrors, snoozeTargetISO, tomorrowSnoozeLabel } from "../src/modules/todo/taskActions.ts";

test("quick create requires a deadline for both due and advance reminders and for recurrence", () => {
  const draft = { ...emptyTaskDraft(), title: "续费" };
  assert.equal(quickTaskErrors(draft, "none", "none").invalid, false);
  for (const [repeat, reminder] of [["none", "0"], ["none", "-60"], ["fixed:day:1", "none"], ["fixed:week:1", "-1440"]]) {
    const errors = quickTaskErrors(draft, repeat, reminder);
    assert.ok(errors.invalid && errors.dueAt);
    assert.equal(quickTaskErrors({ ...draft, dueAt: "2027-01-02T09:00:00Z" }, repeat, reminder).invalid, false);
  }
});

test("snoozeTargetISO advances from a future nextFireAt instead of pulling earlier", () => {
  const now = new Date("2026-12-28T11:40:00.000Z");
  const fireAt = "2026-12-28T14:00:00.000Z";

  assert.equal(snoozeTargetISO("15m", fireAt, now), "2026-12-28T14:15:00.000Z");
  assert.equal(snoozeTargetISO("1h", fireAt, now), "2026-12-28T15:00:00.000Z");
});

test("snoozeTargetISO advances from now when nextFireAt is already in the past or absent", () => {
  const now = new Date("2026-12-28T11:40:00.000Z");
  const overdue = "2026-12-28T09:00:00.000Z";

  assert.equal(snoozeTargetISO("15m", overdue, now), "2026-12-28T11:55:00.000Z");
  assert.equal(snoozeTargetISO("1h", overdue, now), "2026-12-28T12:40:00.000Z");
  assert.equal(snoozeTargetISO("1h", null, now), "2026-12-28T12:40:00.000Z");
});

test("snoozeTargetISO tomorrow preset moves to 09:00 after max(now, nextFireAt)", () => {
  const now = new Date(2026, 11, 28, 19, 40, 0, 0);
  const futureDay = new Date(2026, 11, 30, 14, 0, 0, 0).toISOString();

  const fromToday = new Date(snoozeTargetISO("tomorrow", null, now));
  assert.equal(fromToday.getFullYear(), 2026);
  assert.equal(fromToday.getMonth(), 11);
  assert.equal(fromToday.getDate(), 29);
  assert.equal(fromToday.getHours(), 9);
  assert.equal(fromToday.getMinutes(), 0);

  const fromFuture = new Date(snoozeTargetISO("tomorrow", futureDay, now));
  assert.equal(fromFuture.getFullYear(), 2026);
  assert.equal(fromFuture.getMonth(), 11);
  assert.equal(fromFuture.getDate(), 31);
  assert.equal(fromFuture.getHours(), 9);
  assert.equal(fromFuture.getMinutes(), 0);
});

test("formatSnoozeTime formats same day, tomorrow, later this year, and next year clearly", () => {
  const now = new Date(2026, 11, 28, 19, 40, 0, 0);

  assert.equal(formatSnoozeTime(new Date(2026, 11, 28, 23, 5, 0, 0).toISOString(), now), "23:05");
  assert.equal(formatSnoozeTime(new Date(2026, 11, 29, 9, 0, 0, 0).toISOString(), now), "明天 09:00");
  assert.equal(formatSnoozeTime(new Date(2026, 11, 31, 9, 0, 0, 0).toISOString(), now), "12/31 09:00");
  assert.equal(formatSnoozeTime(new Date(2027, 0, 1, 9, 0, 0, 0).toISOString(), now), "2027/1/1 09:00");
});

test("tomorrowSnoozeLabel reflects actual target date when reminder is already on a future date", () => {
  const now = new Date(2026, 11, 28, 19, 40, 0, 0);
  const todayLater = new Date(2026, 11, 28, 22, 0, 0, 0).toISOString();
  const overdue = new Date(2026, 11, 26, 10, 0, 0, 0).toISOString();
  const tomorrow = new Date(2026, 11, 29, 14, 0, 0, 0).toISOString();
  const yearEnd = new Date(2026, 11, 31, 14, 0, 0, 0).toISOString();

  assert.equal(tomorrowSnoozeLabel(null, now), "明天 09:00");
  assert.equal(tomorrowSnoozeLabel(todayLater, now), "明天 09:00");
  assert.equal(tomorrowSnoozeLabel(overdue, now), "明天 09:00");
  assert.equal(tomorrowSnoozeLabel(tomorrow, now), "12/30 09:00");
  assert.equal(tomorrowSnoozeLabel(yearEnd, now), "2027/1/1 09:00");
});
