// Run: node --test __tests__/
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCommand } from '../commandParser.js';

const NOW = new Date(2027, 0, 1, 10, 0); // Friday 1 Jan 2027, 10:00
const run = (s, now = NOW) => analyzeCommand(s, now);
const f = (d) => `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const opts = (r) => r.periodOptions.map((o) => f(o.date));

const check = (s, when, title, now) => test(s, () => {
  const r = run(s, now);
  assert.equal(f(r.triggerDate), when);
  assert.equal(r.needsPeriod, false);
  if (title) assert.equal(r.title, title);
});
const ask = (s, options, title, now) => test(`${s} (asks AM/PM)`, () => {
  const r = run(s, now);
  assert.equal(r.needsPeriod, true);
  assert.deepEqual(opts(r), options);
  if (title) assert.equal(r.title, title);
});

// Mohamed's work sentences
ask('فكرني بكرة الساعة خمسة عندي زيارة احمد', ['1/2 05:00', '1/2 17:00'], 'زيارة احمد');
check('متابعة احمد بعد اسبوع', '1/8 09:00', 'متابعة احمد');
check('فكرني كمان ساعة عندي متابعة', '1/1 11:00', 'متابعة');
test('اتصلي بمحمد سمير', () => {
  assert.deepEqual(run('اتصلي بمحمد سمير'), { kind: 'contact', action: 'call', name: 'محمد سمير' });
});
ask('فكرني الخميس الساعة 3', ['1/7 03:00', '1/7 15:00']);
check('بعد ساعة ونص فكرني اكلم العميل', '1/1 11:30', 'اكلم العميل');
check('الساعة 12 بالليل فكرني', '1/2 00:00', 'تذكير');
check('يوم 15 فكرني بالتحصيل', '1/15 09:00', 'التحصيل');

// Spelling with ه and other cases from the screenshots
ask('بكره عندي ميعاد الساعه 10:00 اكلم احمد', ['1/2 10:00', '1/2 22:00'], 'اكلم احمد');
check('فكرني بكره الساعه خمسه الصبح', '1/2 05:00');
check('بعد ساعتين كلم العميل', '1/1 12:00');
check('كمان نص ساعه', '1/1 10:30');
check('بعد ٣ ايام فكرني', '1/4 09:00');
check('بكرة الساعة 2 بالليل', '1/2 02:00');
check('يوم 15 فكرني', '2/15 09:00', null, new Date(2027, 0, 20, 10, 0));
check('يوم 31 فكرني', '3/31 09:00', null, new Date(2027, 1, 1, 10, 0));
test('كلم احمد بكره is an appointment, not an immediate call', () => {
  assert.equal(run('كلم احمد بكره').kind, 'appointment');
});
