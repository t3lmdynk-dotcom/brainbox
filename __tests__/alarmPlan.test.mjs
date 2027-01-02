import test from 'node:test';
import assert from 'node:assert/strict';
import { planTriggers, diffTriggers, findConflicts, offsetFromCreation, createAlarmQueue } from '../alarmPlan.js';

const NOW = new Date(2027, 0, 2, 10, 0).getTime();
const MIN = 60000;
const ap = (id, mins, title = 'زيارة') => ({ id, title, triggerAt: NOW + mins * MIN });
const row = (id, apId, at, title = 'زيارة', extra = {}) => ({
  notification: { id, data: { appointmentId: apId, title, ...extra } }, trigger: { timestamp: at },
});
const scheduled = (a) => planTriggers(a, NOW).map((t) => row(t.id, a.id, t.at, a.title));
const ids = (r) => r.schedule.map((t) => t.id).sort();

test('alarm and both reminders', () => assert.equal(planTriggers(ap('a', 60), NOW).length, 3));
test('past reminders are skipped', () => assert.deepEqual(planTriggers(ap('a', 10), NOW).map((t) => t.kind), ['5', 'at']));
test('past appointment gets nothing', () => assert.equal(planTriggers(ap('a', -1), NOW).length, 0));
test('missing alarms are restored', () => assert.equal(diffTriggers([ap('a', 60)], [], { now: NOW }).schedule.length, 3));
test('no duplicates when already scheduled', () => {
  const a = ap('a', 60);
  assert.deepEqual(diffTriggers([a], scheduled(a), { now: NOW }), { cancel: [], schedule: [] });
});
test('edited time replaces all three', () => {
  const r = diffTriggers([ap('a', 120)], scheduled(ap('a', 60)), { now: NOW });
  assert.deepEqual(ids(r), ['appt-a-30', 'appt-a-5', 'appt-a-at']);
});
test('edited title is rescheduled', () => assert.equal(diffTriggers([ap('a', 60, 'جديد')], scheduled(ap('a', 60)), { now: NOW }).schedule.length, 3));
test('deleted appointment is cancelled', () => {
  assert.equal(diffTriggers([], scheduled(ap('a', 60)), { now: NOW, mayCancelUnknown: true }).cancel.length, 3);
});
test('offline or empty list never wipes alarms', () => assert.equal(diffTriggers([], scheduled(ap('a', 60)), { now: NOW }).cancel.length, 0));
test('old random ids are replaced', () => {
  const a = ap('a', 60);
  const r = diffTriggers([a], [row('XyZ', 'a', a.triggerAt)], { now: NOW });
  assert.deepEqual(r.cancel, ['XyZ']);
  assert.equal(r.schedule.length, 3);
});
test('snooze survives, unless the appointment was edited', () => {
  const a = ap('a', -5);
  const snooze = [row('appt-a-snooze', 'a', NOW + 5 * MIN, a.title, { forTime: String(a.triggerAt) })];
  assert.equal(diffTriggers([a], snooze, { now: NOW }).cancel.length, 0);
  assert.equal(diffTriggers([ap('a', 60)], snooze, { now: NOW }).cancel.length, 1);
});
test('notifications off cancels appointment alarms only', () => {
  const daily = { notification: { id: 'brainbox-daily-1', data: { type: 'daily' } } };
  assert.equal(diffTriggers([ap('a', 60)], [...scheduled(ap('a', 60)), daily], { now: NOW, enabled: false }).cancel.length, 3);
});
test('conflict inside 30 minutes only', () => {
  const list = [ap('a', 60), ap('b', 90), ap('c', 200)];
  assert.deepEqual(findConflicts(list, NOW + 75 * MIN).map((a) => a.id), ['a', 'b']);
  assert.deepEqual(findConflicts(list, NOW + 90 * MIN).map((a) => a.id), ['b']);
});
test('editing does not conflict with itself', () => assert.equal(findConflicts([ap('a', 60)], NOW + 60 * MIN, 'a').length, 0));
test('dayOffset from creation day', () => assert.equal(offsetFromCreation(new Date(2026, 11, 31, 23, 0).getTime(), NOW), 2));

test('exactly 30 minutes apart is not a conflict; 29 is', () => {
  assert.equal(findConflicts([ap('a', 60)], NOW + 90 * MIN).length, 0);
  assert.equal(findConflicts([ap('a', 60)], NOW + 30 * MIN).length, 0);
  assert.equal(findConflicts([ap('a', 60)], NOW + 89 * MIN).length, 1);
});
test('sign-out cancels after running work and drops queued syncs', async () => {
  const q = createAlarmQueue();
  const log = [];
  let release;
  q.run(async (isStopped) => {
    await new Promise((r) => { release = r; });
    if (!isStopped()) log.push('late schedule');
  });
  q.run(() => log.push('queued sync'));
  await Promise.resolve(); await Promise.resolve();
  const done = q.stop(() => log.push('cancel all'));
  q.run(() => log.push('sync after sign-out'));
  release();
  await done; await q.run(() => {});
  assert.deepEqual(log, ['cancel all']);
  q.resume();
  await q.run(() => log.push('next login'));
  assert.deepEqual(log, ['cancel all', 'next login']);
});
