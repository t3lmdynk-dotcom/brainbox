// Pure scheduling rules (no native imports) so they can be tested in Node.
export const PREFIX = 'appt-';
export const CONFLICT_MINUTES = 30;

// Alarm at the time, plus reminders 30 and 5 minutes before; future only.
export function planTriggers(ap, now = Date.now()) {
  if (!ap || !ap.id || typeof ap.triggerAt !== 'number') return [];
  return [['30', 30], ['5', 5], ['at', 0]]
    .map(([kind, mins]) => ({
      id: `${PREFIX}${ap.id}-${kind}`, kind, mins, at: ap.triggerAt - mins * 60000, appointment: ap,
    }))
    .filter((t) => t.at > now);
}

// existing: rows from notifee.getTriggerNotifications().
// mayCancelUnknown must be true only when the list came from the server:
// an offline or half-loaded list must never wipe scheduled alarms.
export function diffTriggers(appointments, existing, { now = Date.now(), enabled = true, mayCancelUnknown = false } = {}) {
  const byId = new Map(appointments.map((a) => [a.id, a]));
  const wanted = new Map();
  if (enabled) appointments.forEach((a) => planTriggers(a, now).forEach((t) => wanted.set(t.id, t)));
  const cancel = [];
  for (const row of existing || []) {
    const n = (row && row.notification) || {};
    const data = n.data || {};
    const apId = data.appointmentId;
    if (!apId) continue; // daily summary, test alarm
    const ap = byId.get(apId);
    if (!enabled) { cancel.push(n.id); continue; }
    if (!ap) { if (mayCancelUnknown) cancel.push(n.id); continue; }
    if (n.id === `${PREFIX}${apId}-snooze`) {
      if (Number(data.forTime) !== ap.triggerAt) cancel.push(n.id); // edited since
      continue;
    }
    const want = wanted.get(n.id);
    const at = row.trigger && row.trigger.timestamp;
    if (want && want.at === at && data.title === ap.title) wanted.delete(n.id); // already right
    else if (!want) cancel.push(n.id); // old random id, or no longer due
  }
  return { cancel, schedule: [...wanted.values()] };
}

// Other appointments closer than CONFLICT_MINUTES to the given time.
export function findConflicts(appointments, when, excludeId = null) {
  if (!Number.isFinite(when)) return [];
  return appointments.filter((a) => a.id !== excludeId && typeof a.triggerAt === 'number'
    && Math.abs(a.triggerAt - when) < CONFLICT_MINUTES * 60000);
}

// dayOffset stays relative to the creation day, which is how 2.3.1 reads it.
export function offsetFromCreation(createdMs, when) {
  const day = (ms) => { const d = new Date(ms); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  return Math.round((day(when) - day(createdMs)) / 86400000);
}

// Serialises alarm work. stop() (sign-out) drops anything still queued, so a
// late sync cannot bring the old account's alarms back.
export function createAlarmQueue() {
  let tail = Promise.resolve();
  let stopped = false;
  const chain = (fn) => { tail = tail.then(fn).catch(() => {}); return tail; };
  return {
    run: (task) => chain(() => (stopped ? undefined : task(() => stopped))),
    stop: (cleanup) => { stopped = true; return chain(cleanup); },
    resume: () => { stopped = false; },
  };
}
