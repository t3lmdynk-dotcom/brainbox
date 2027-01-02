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

const NUM = '(\\d{1,2}|واحدة|واحده|واحد|اتنين|اثنين|تلاتة|تلاته|ثلاثة|ثلاثه|اربعة|اربعه|خمسة|خمسه|ستة|سته|سبعة|سبعه|تمانية|تمانيه|ثمانية|ثمانيه|تسعة|تسعه|عشرة|عشره|حداشر|اتناشر)';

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

const WD = '(الاحد|الاتنين|الاثنين|التلات|الثلاثاء|الثلاثا|الاربع|الاربعاء|الخميس|الجمع[ةه]|السبت)';
const REL_UNIT = '(دقيق[ةه]|دقايق|دقائق|ساع[ةه]|ساعات|ساعتين|دقيقتين|يومين|ايام|يوم|اسبوعين|اسابيع|اسبوع)';
// «بعد ساعة ونص», «كمان ساعتين», «بعد 3 ايام», «بعد نص ساعة»
const RELATIVE = `(?<!\\S)(?:كمان|بعد)\\s+(?:(نص|ربع|تلت)\\s+|${NUM}\\s*)?${REL_UNIT}(?:\\s+و\\s*(نص|ربع|تلت))?(?!\\S)`;
const CLOCK = `الساع[ةه]\\s+${NUM}(?::(\\d{2}))?(?:\\s+و\\s*(نص|ربع|تلت))?(?:\\s+الا\\s+(ربع|تلت))?`;
const PERIOD = '(?<!\\S)(صباحا|الصبح|الفجر|مساء|بالليل|الضهر|ظهرا|العصر|عصرا|المغرب)(?!\\S)';
const MONTH_DAY = '(?<!\\S)يوم\\s+(\\d{1,2})(?!\\S)(?:\\s+(?:في\\s+)?الشهر(?:\\s+(?:الجاي|القادم))?)?';
const WEEKDAY = `(?<!\\S)(?:يوم\\s+)?${WD}(?:\\s+(?:الجاي|القادم))?(?!\\S)`;

function cleanTitle(original, normalized) {
  let title = ` ${normalized} `;
  const removals = [
    new RegExp(RELATIVE, 'g'),
    /(?<!\S)(فكرني|ذكرني|فكروني|نبهني)(\s+ب(?=ال)|(?!\S))/g,
    /(اعمل|ضيف|سجل|اكتب)\s+(لي\s+)?(مهم[ةه]|موعد|معاد|ميعاد)/g,
    /بعد\s+بكر[ةه]/g,
    /الاسبوع\s+(الجاي|القادم)/g,
    /(?<!\S)(بكر[ةه]|النهارد[ةه])(?!\S)/g,
    new RegExp(CLOCK, 'g'),
    new RegExp(PERIOD, 'g'),
    new RegExp(MONTH_DAY, 'g'),
    new RegExp(WEEKDAY, 'g'),
  ];
  removals.forEach((re) => { title = title.replace(re, ' '); });
  title = title
    .replace(/\s+/g, ' ')
    .replace(/^[\s،,.؛:!?؟-]+|[\s،,.؛:!?؟-]+$/g, '')
    .trim();
  title = title.replace(/^(اني|انني|ان)\s+/, '').replace(/^عندي\s+(?:(?:ميعاد|معاد|موعد)\s+)?/, '').trim();
  return title || 'تذكير';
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
  const hasTimeMarker = /(فكرني|ذكرني|نبهني|موعد|معاد|ميعاد|متابعة|متابعه|بكرة|بكره|النهاردة|النهارده|بعد|كمان|الساعة|الساعه|يوم\s|الاحد|الاتنين|الاثنين|التلات|الثلاثاء|الاربع|الخميس|الجمعة|الجمعه|السبت)/.test(t);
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

  const at = (base, addDays, hour, minute) => {
    const d = new Date(base);
    d.setDate(d.getDate() + addDays);
    d.setHours(hour, minute, 0, 0);
    return d;
  };

  // ---- Relative: minutes/hours from now, or whole days/weeks
  let relativeMinutes = null;
  let relativeDays = null;
  let m = t.match(new RegExp(RELATIVE));
  if (m) {
    const [, lead, num, unit, tail] = m;
    const part = { 'نص': 0.5, 'ربع': 0.25, 'تلت': 1 / 3 };
    const dual = /تين$|ين$/.test(unit);
    const amount = lead ? part[lead] : (num ? numberValue(num) : (dual ? 2 : 1)) + (tail ? part[tail] : 0);
    if (/ساع/.test(unit)) relativeMinutes = Math.round(amount * 60);
    else if (/دقيق|دقايق|دقائق/.test(unit)) relativeMinutes = Math.round(amount);
    else relativeDays = amount * (/اسبوع|اسابيع/.test(unit) ? 7 : 1);
  }

  // ---- Clock time and period
  let clock = null;
  m = t.match(new RegExp(CLOCK));
  if (m) {
    let hour = numberValue(m[1]);
    let minute = m[2] ? parseInt(m[2], 10) : 0;
    if (m[3] === 'نص') minute = 30;
    if (m[3] === 'ربع') minute = 15;
    if (m[3] === 'تلت') minute = 20;
    if (m[4] === 'ربع') { minute = 45; hour -= 1; }
    if (m[4] === 'تلت') { minute = 40; hour -= 1; }
    if (hour === 0 && m[4]) hour = 12;
    if (hour != null && hour >= 0 && hour <= 23) clock = { hour, minute };
  }
  const period = (t.match(new RegExp(PERIOD)) || [])[1] || null;

  // ---- Day: relative days, بكرة, weekday, day of month
  let dayOffset = 0;
  let hasDay = false;
  let weekly = false;
  let monthDay = null;
  const wd = t.match(new RegExp(WEEKDAY));
  const md = t.match(new RegExp(MONTH_DAY));
  if (relativeDays != null) { dayOffset = relativeDays; hasDay = true; }
  else if (/الاسبوع\s+(?:الجاي|القادم)/.test(t)) { dayOffset = 7; hasDay = true; }
  else if (/بعد\s+بكر[ةه]/.test(t)) { dayOffset = 2; hasDay = true; }
  else if (/(?<!\S)بكر[ةه](?!\S)/.test(t)) { dayOffset = 1; hasDay = true; }
  else if (md && +md[1] >= 1 && +md[1] <= 31) { monthDay = +md[1]; hasDay = true; }
  else if (wd) {
    dayOffset = (WEEKDAYS[wd[1]] - now.getDay() + 7) % 7;
    weekly = true;
    hasDay = true;
  } else if (/(?<!\S)النهارد[ةه](?!\S)/.test(t)) hasDay = true;

  // Builds the date for a given hour on the requested day.
  const resolve = (hour, minute, extraDays = 0) => {
    if (monthDay != null) {
      for (let i = 0; i < 13; i += 1) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, monthDay, hour, minute);
        if (d.getDate() !== monthDay) continue; // month has no 31st etc.
        d.setDate(d.getDate() + extraDays);
        if (d.getTime() > now.getTime()) return d;
      }
    }
    let d = at(now, dayOffset + extraDays, hour, minute);
    if (d.getTime() <= now.getTime()) {
      if (weekly) d = at(d, 7, hour, minute);
      else if (!hasDay) d = at(d, 1, hour, minute);
    }
    return d;
  };

  let target = null;
  let periodOptions = null;
  if (relativeMinutes != null) {
    target = new Date(now.getTime() + relativeMinutes * 60000);
    target.setSeconds(0, 0);
  } else if (clock) {
    const { hour: h, minute } = clock;
    if (h > 12 || h === 0) target = resolve(h, minute);
    else if (period) {
      if (/صباحا|الصبح|الفجر/.test(period)) target = resolve(h % 12, minute);
      else if (period === 'بالليل' && h === 12) target = resolve(0, minute, 1); // midnight ending that day
      else if (period === 'بالليل' && h <= 4) target = resolve(h, minute);
      else target = resolve((h % 12) + 12, minute);
    } else {
      // No period said: offer both and let the person choose.
      periodOptions = [
        { label: 'الصبح', date: resolve(h % 12, minute) },
        { label: h === 12 ? 'نص الليل' : 'بالليل / بعد الضهر', date: h === 12 ? resolve(0, minute, 1) : resolve(h + 12, minute) },
      ];
      if (h === 12) periodOptions[0] = { label: 'الضهر', date: resolve(12, minute) };
      const sorted = periodOptions.map((o) => o.date).sort((x, y) => x - y);
      target = hasDay ? periodOptions[h === 12 ? 0 : 1].date : sorted[0];
    }
  } else if (hasDay && (dayOffset > 0 || monthDay != null || weekly)) {
    target = resolve(9, 0);
  } else {
    target = new Date(now.getTime() + 60 * 60000);
    target.setSeconds(0, 0);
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
    periodOptions,
    needsPeriod: !!periodOptions,
    dayOffset: target ? Math.round((startOf(target) - startOf(now)) / 86400000) : 0,
    dateLabel: target ? dateLabel(target, now) : '',
  };
}
