// Egyptian Arabic command parser for BrainBox.
// Turns a spoken/typed sentence into an appointment (BrainBox is
// appointments only) with a clean title and a concrete trigger date.
// Pure functions, no dependencies.

const NUMBER_WORDS = {
  'واحد': 1, 'واحدة': 1, 'واحده': 1,
  'اتنين': 2, 'اثنين': 2, 'اتنبن': 2,
  'تلاتة': 3, 'تلاته': 3, 'ثلاثة': 3, 'ثلاثه': 3, 'تلت': 3,
  'اربعة': 4, 'اربعه': 4, 'أربعة': 4,
  'خمسة': 5, 'خمسه': 5,
  'ستة': 6, 'سته': 6,
  'سبعة': 7, 'سبعه': 7,
  'تمانية': 8, 'تمانيه': 8, 'ثمانية': 8, 'ثمانيه': 8,
  'تسعة': 9, 'تسعه': 9,
  'عشرة': 10, 'عشره': 10,
  'حداشر': 11, 'احداشر': 11,
  'اتناشر': 12, 'اثناشر': 12,
};

const WEEKDAYS = {
  'الاحد': 0, 'الأحد': 0,
  'الاتنين': 1, 'الاثنين': 1, 'الاثنبن': 1,
  'التلات': 2, 'الثلاثاء': 2, 'الثلاثا': 2,
  'الاربع': 3, 'الأربعاء': 3, 'الاربعاء': 3,
  'الخميس': 4,
  'الجمعة': 5, 'الجمعه': 5,
  'السبت': 6,
};

export function normalizeDigits(text) {
  return String(text || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

function normalizeForMatch(text) {
  return normalizeDigits(text)
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/ـ/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

function numberValue(token) {
  if (!token) return null;
  if (/^\d+$/.test(token)) return parseInt(token, 10);
  const key = normalizeForMatch(token);
  return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, key)
    ? NUMBER_WORDS[key]
    : null;
}

const NUM = '(\\d{1,2}|واحدة|واحده|واحد|اتنين|اثنين|تلاتة|تلاته|ثلاثة|ثلاثه|اربعة|اربعه|خمسة|خمسه|ستة|سته|سبعة|سبعه|تمانية|تمانيه|ثمانية|تسعة|تسعه|عشرة|عشره|حداشر|اتناشر)';

function pad(n) {
  return String(n).padStart(2, '0');
}

export function formatTime24(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function dateLabel(date, now = new Date()) {
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOf(date) - startOf(now)) / 86400000);
  if (diffDays === 0) return 'النهاردة';
  if (diffDays === 1) return 'بكرة';
  if (diffDays === 2) return 'بعد بكرة';
  const days = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
  return `${days[date.getDay()]} ${date.getDate()}/${date.getMonth() + 1}`;
}

function cleanTitle(original, normalized) {
  let title = ` ${normalized} `;
  const removals = [
    /(فكرني|ذكرني|فكروني|نبهني)/g,
    /(اعمل|ضيف|سجل|اكتب)\s+(لي\s+)?(مهمة|مهمه|موعد|معاد|ميعاد)/g,
    /بعد\s+بكرة/g,
    /(بعد|كمان)\s+(اسبوع|أسبوع)/g,
    /الاسبوع\s+(الجاي|القادم)/g,
    /بكرة/g,
    /النهاردة/g,
    /النهارده/g,
    new RegExp(`(كمان|بعد)\\s+${NUM}\\s*(دقيقة|دقيقه|دقايق|دقائق|ساعة|ساعه|ساعات)`, 'g'),
    /(كمان|بعد)\s+(نص|ربع)\s+ساعة/g,
    /(كمان|بعد)\s+(ساعتين|دقيقتين)/g,
    new RegExp(`الساعة\\s+${NUM}(:\\d{2})?(\\s+و(نص|ربع|تلت))?(\\s+الا\\s+(ربع|تلت))?`, 'g'),
    /(صباحا|مساء|الصبح|بالليل|الضهر|ظهرا|العصر|عصرا|المغرب)/g,
    /يوم\s+(الاحد|الاتنين|الاثنين|التلات|الثلاثاء|الاربع|الأربعاء|الخميس|الجمعة|السبت)/g,
  ];
  removals.forEach((re) => { title = title.replace(re, ' '); });
  title = title
    .replace(/\s+/g, ' ')
    .replace(/^[\s،,.؛:!?؟-]+|[\s،,.؛:!?؟-]+$/g, '')
    .trim();
  // Drop a leading "اني/ان" left behind by "فكرني اني ..."
  title = title.replace(/^(اني|انني|ان)\s+/, '').trim();
  return title || original.trim();
}

// Immediate contact commands (2.3.1): «اتصلي بمحمد سمير», «كلم محمد»,
// «ابعت واتساب لمحمد», "call Mohamed", "whatsapp Mohamed". Anything
// with a reminder/time marker («فكرني أكلم أحمد بكرة») stays an
// appointment, never an immediate call.
const L_NAMES = new Set(['لينا', 'ليلى', 'ليلي', 'لبنى', 'لمى', 'لؤي', 'لطفي', 'لارا', 'لؤلؤة']);
const B_NAMES = new Set(['باسم', 'بدر', 'بسمة', 'بسمه', 'بهاء', 'بلال', 'بشير', 'باسل', 'بولا', 'بيتر', 'بشري', 'بشرى']);
function stripNamePreposition(name, prep) {
  const parts = name.split(' ');
  let first = parts[0] || '';
  if (first.startsWith(prep + prep)) first = first.slice(1);
  else if (first.startsWith(prep) && first.length > 2 && !L_NAMES.has(first) && !B_NAMES.has(first)) {
    first = first.slice(1);
  }
  parts[0] = first;
  return parts.join(' ').trim();
}
export function parseContactCommand(text) {
  const original = String(text || '').trim();
  const t = normalizeForMatch(original)
    .replace(/^(يا\s+سوسو|سوسو|لو\s+سمحت|من\s+فضلك)\s+/, '');
  if (!t) return null;
  const hasTimeMarker = /(فكرني|ذكرني|نبهني|موعد|معاد|ميعاد|متابعة|متابعه|بكرة|النهاردة|النهارده|بعد|كمان|الساعة|يوم\s)/.test(t);
  if (hasTimeMarker) return null;
  let m = t.match(/^(?:ابعت|ابعتي|ابعث|ابعتلي)\s+(?:رسالة\s+)?(?:واتساب|واتس\s*اب|whatsapp)\s+(?:ل\s+|الى\s+|إلى\s+)?(.+)$/i)
    || t.match(/^(?:افتح|افتحي)\s+(?:واتساب|whatsapp)\s+(?:مع\s+|ل\s+)?(.+)$/i)
    || t.match(/^(?:واتساب|whatsapp)\s+(.+)$/i)
    || t.match(/^send\s+(?:a\s+)?whatsapp\s+(?:to\s+)?(.+)$/i)
    || t.match(/^message\s+(.+?)\s+on\s+whatsapp$/i);
  if (m && m[1].trim()) {
    return { kind: 'contact', action: 'whatsapp', name: stripNamePreposition(m[1].trim(), 'ل') };
  }
  m = t.match(/^(?:اتصل|اتصلي|اتصلى|اتصللي)\s+(?:ب\s+|على\s+)?(.+)$/)
    || t.match(/^(?:رن|رني)\s+على\s+(.+)$/)
    || t.match(/^call\s+(.+)$/i);
  if (m && m[1].trim()) {
    return { kind: 'contact', action: 'call', name: stripNamePreposition(m[1].trim(), 'ب') };
  }
  m = t.match(/^(?:كلم|كلمي|كلمى)\s+(.+)$/);
  if (m && m[1].trim()) {
    return { kind: 'contact', action: 'call', name: m[1].trim() };
  }
  return null;
}

export function analyzeCommand(text, now = new Date()) {
  const original = String(text || '').trim();
  const contactCommand = parseContactCommand(original);
  if (contactCommand) return contactCommand;
  const t = normalizeForMatch(original);

  const isFollowUp = /(متابعة|متابعه)/.test(t);

  // ---- Relative time: كمان/بعد X دقيقة/ساعة، نص ساعة، ربع ساعة، ساعتين
  let relativeMinutes = null;
  let m = t.match(new RegExp(`(?:كمان|بعد)\\s+${NUM}\\s*(دقيقة|دقيقه|دقايق|دقائق|ساعة|ساعه|ساعات)`));
  if (m) {
    const amount = numberValue(m[1]);
    if (amount != null) {
      relativeMinutes = /ساع/.test(m[2]) ? amount * 60 : amount;
    }
  }
  if (relativeMinutes == null && /(?:كمان|بعد)\s+نص\s+ساعة/.test(t)) relativeMinutes = 30;
  if (relativeMinutes == null && /(?:كمان|بعد)\s+ربع\s+ساعة/.test(t)) relativeMinutes = 15;
  if (relativeMinutes == null && /(?:كمان|بعد)\s+ساعتين/.test(t)) relativeMinutes = 120;
  if (relativeMinutes == null && /(?:كمان|بعد)\s+دقيقتين/.test(t)) relativeMinutes = 2;

  // ---- Day offset: بكرة / بعد بكرة / weekday name
  let dayOffset = 0;
  let hasDay = false;
  if (/(?:بعد|كمان)\s+(?:اسبوع|أسبوع)|الاسبوع\s+(?:الجاي|القادم)/.test(t)) { dayOffset = 7; hasDay = true; }
  else if (/بعد\s+بكرة/.test(t)) { dayOffset = 2; hasDay = true; }
  else if (/بكرة/.test(t)) { dayOffset = 1; hasDay = true; }
  else {
    const wd = t.match(/يوم\s+(الاحد|الاتنين|الاثنين|التلات|الثلاثاء|الاربع|الأربعاء|الخميس|الجمعة|السبت)/);
    if (wd && WEEKDAYS[wd[1]] != null) {
      dayOffset = (WEEKDAYS[wd[1]] - now.getDay() + 7) % 7;
      hasDay = true;
    }
  }

  // ---- Clock time: الساعة خمسة ونص مساءً / الساعة 5:30
  let clock = null;
  m = t.match(new RegExp(`الساعة\\s+${NUM}(?::(\\d{2}))?(?:\\s+و(نص|ربع|تلت))?(?:\\s+الا\\s+(ربع|تلت))?`));
  if (m) {
    let hour = numberValue(m[1]);
    let minute = m[2] ? parseInt(m[2], 10) : 0;
    if (m[3] === 'نص') minute = 30;
    if (m[3] === 'ربع') minute = 15;
    if (m[3] === 'تلت') minute = 20;
    if (m[4] === 'ربع') { minute = 45; hour -= 1; }
    if (m[4] === 'تلت') { minute = 40; hour -= 1; }
    if (hour != null && hour >= 0 && hour <= 23) clock = { hour, minute };
  }

  const isMorning = /(صباحا|الصبح)/.test(t);
  const isEvening = /(مساء|بالليل|العصر|عصرا|المغرب)/.test(t);
  const isNoon = /(الضهر|ظهرا)/.test(t);

  // Appointments only: every command becomes an appointment. Without a
  // spoken time it defaults below (one hour from now, or 9am that day).
  const isAppointment = true;

  let target = null;
  if (relativeMinutes != null) {
    target = new Date(now.getTime() + relativeMinutes * 60000);
    // Snap to the exact minute shown to the user (01:29 means 01:29:00),
    // so the reminder never fires in the previous minute.
    target.setSeconds(0, 0);
  } else if (clock) {
    const build = (extraDays, hour) => {
      const d = new Date(now);
      d.setDate(d.getDate() + dayOffset + extraDays);
      d.setHours(hour, clock.minute, 0, 0);
      return d;
    };
    if (isMorning) {
      target = build(0, clock.hour % 12);
    } else if (isEvening || isNoon) {
      target = build(0, clock.hour < 12 ? clock.hour + 12 : clock.hour);
    } else if (clock.hour > 12 || clock.hour === 0) {
      target = build(0, clock.hour);
    } else {
      // No period said: pick the next sensible occurrence (5 -> 17:00 today,
      // or tomorrow afternoon if both passed), unless a day was named.
      const candidates = [build(0, clock.hour), build(0, clock.hour + 12)];
      target = candidates.find((d) => d.getTime() > now.getTime()) || null;
      if (!target) target = build(1, clock.hour + 12);
      if (hasDay && dayOffset > 0) target = build(0, clock.hour + 12);
    }
    if (target.getTime() <= now.getTime() && !hasDay) {
      target = new Date(target.getTime() + 86400000);
    }
  } else if (isAppointment) {
    // Reminder without a time: default to one hour from now (or 9am that day).
    if (hasDay && dayOffset > 0) {
      target = new Date(now);
      target.setDate(target.getDate() + dayOffset);
      target.setHours(9, 0, 0, 0);
    } else {
      target = new Date(now.getTime() + 60 * 60000);
      target.setSeconds(0, 0);
    }
  }

  let title = cleanTitle(original, t);
  if (isFollowUp) {
    // «متابعة أحمد» / «اعمل متابعة لأحمد بكرة» / «فكرني بمتابعة مع أحمد»
    title = title
      .replace(/^(اعمل|ضيف|سجل|اكتب)\s+/, '')
      .replace(/^ب?متابع[ةه]\s+مع\s+/, 'متابعة ')
      .replace(/^بمتابع[ةه]\s+/, 'متابعة ')
      .replace(/^متابع[ةه]\s+/, 'متابعة ')
      .trim();
    // «متابعة لأحمد»: the ل is a preposition, not part of the name
    // (checked on the original so names like ليلى stay intact).
    if (/متابع[ةه]\s+ل[أإا]/.test(original)) {
      title = title.replace(/^متابعة\s+ل/, 'متابعة ');
    }
    if (!title.startsWith('متابعة')) title = `متابعة ${title}`.trim();
  }
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

  return {
    kind: 'appointment',
    isFollowUp,
    title,
    time24: target ? formatTime24(target) : '',
    triggerDate: target,
    dayOffset: target ? Math.round((startOf(target) - startOf(now)) / 86400000) : 0,
    dateLabel: target ? dateLabel(target, now) : '',
  };
}
