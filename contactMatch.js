// Contact name matching for BrainBox (2.3.1).
// Matches a spoken/typed name against synced contacts even when the
// contact is saved in English and the user says it in Arabic (or the
// reverse): a dictionary of common Arabic/Latin name spellings first,
// then a phonetic consonant skeleton for everything else.
// Pure functions, no dependencies, contacts never leave the device.

// [Arabic, ...Latin spellings] — first entry is the canonical form.
const NAME_ALIASES = [
  ['محمد', 'Mohamed', 'Mohammed', 'Muhammad', 'Mohamad', 'Mohammad', 'Mouhamed'],
  ['أحمد', 'Ahmed', 'Ahmad'],
  ['محمود', 'Mahmoud', 'Mahmud'],
  ['علي', 'Ali', 'Aly'],
  ['حسن', 'Hassan', 'Hasan'],
  ['حسين', 'Hussein', 'Hussain', 'Husain', 'Hossein'],
  ['إبراهيم', 'Ibrahim', 'Ebrahim'],
  ['يوسف', 'Youssef', 'Yousef', 'Yusuf', 'Youssif'],
  ['عمر', 'Omar', 'Umar'],
  ['خالد', 'Khaled', 'Khalid'],
  ['سامي', 'Samy', 'Sami'],
  ['كريم', 'Karim', 'Kareem'],
  ['مصطفى', 'Mostafa', 'Mustafa', 'Moustafa'],
  ['إسلام', 'Islam', 'Eslam'],
  ['عمرو', 'Amr'],
  ['مينا', 'Mina'],
  ['جورج', 'George'],
  ['بيتر', 'Peter'],
  ['مريم', 'Mariam', 'Maryam', 'Mariem'],
  ['فاطمة', 'Fatma', 'Fatima'],
  ['سارة', 'Sara', 'Sarah'],
  ['نور', 'Nour', 'Noor', 'Nur'],
  ['هدى', 'Hoda', 'Huda'],
  ['منى', 'Mona'],
  ['دينا', 'Dina'],
  ['رنا', 'Rana'],
  ['هبة', 'Heba', 'Hiba'],
  ['إيمان', 'Eman', 'Iman'],
  ['أسماء', 'Asmaa', 'Asma'],
  ['سمير', 'Samir', 'Sameer'],
  ['عادل', 'Adel', 'Adil'],
  ['طارق', 'Tarek', 'Tariq', 'Tareq'],
  ['وليد', 'Walid', 'Waleed'],
  ['هاني', 'Hany', 'Hani'],
  ['أيمن', 'Ayman', 'Aiman'],
  ['أشرف', 'Ashraf'],
  ['شريف', 'Sherif', 'Sharif', 'Shereef'],
  ['نبيل', 'Nabil', 'Nabeel'],
  ['فادي', 'Fady', 'Fadi'],
  ['رامي', 'Ramy', 'Rami'],
  ['باسم', 'Bassem', 'Basim', 'Basem'],
  ['حازم', 'Hazem', 'Hazim'],
  ['عزت', 'Ezzat', 'Ezat'],
  ['ناصر', 'Nasser', 'Nasr', 'Naser'],
  ['سيد', 'Sayed', 'Sayyed', 'Elsayed'],
  ['عبد الله', 'Abdullah', 'Abdallah', 'Abdellah'],
  ['عبد الرحمن', 'Abdelrahman', 'Abdulrahman', 'Abdel Rahman', 'Abdul Rahman'],
  ['عبد الحميد', 'Abdelhamid', 'Abdulhamid'],
  ['عبد العزيز', 'Abdelaziz', 'Abdulaziz'],
  ['عبد الناصر', 'Abdelnasser', 'Abdel Nasser'],
  ['حسام', 'Hossam', 'Husam', 'Hosam'],
  ['هشام', 'Hesham', 'Hisham'],
  ['وائل', 'Wael', 'Wail'],
  ['تامر', 'Tamer', 'Tamir'],
  ['عماد', 'Emad', 'Imad'],
  ['جمال', 'Gamal', 'Jamal'],
  ['كمال', 'Kamal'],
  ['صلاح', 'Salah'],
  ['رضا', 'Reda', 'Rida'],
  ['سعيد', 'Saeed', 'Said'],
  ['مجدي', 'Magdy', 'Magdi'],
  ['حمدي', 'Hamdy', 'Hamdi'],
  ['فتحي', 'Fathy', 'Fathi'],
  ['صبحي', 'Sobhy', 'Sobhi'],
  ['شعبان', 'Shaaban', 'Shaban'],
  ['رمضان', 'Ramadan'],
  ['عثمان', 'Osman', 'Othman', 'Usman'],
  ['سليمان', 'Soliman', 'Sulaiman', 'Suleiman'],
  ['إسماعيل', 'Ismail', 'Ismaeel', 'Esmail'],
  ['يحيى', 'Yehia', 'Yahya', 'Yehya'],
  ['زكريا', 'Zakaria', 'Zakariya'],
  ['أيوب', 'Ayoub', 'Ayub'],
  ['نبيلة', 'Nabila'],
  ['سحر', 'Sahar'],
  ['عبير', 'Abeer', 'Abir'],
  ['ريم', 'Reem', 'Rim'],
  ['دعاء', 'Doaa', 'Duaa'],
  ['شيماء', 'Shaimaa', 'Shaymaa'],
  ['ولاء', 'Walaa'],
  ['آية', 'Aya'],
  ['ندى', 'Nada'],
  ['سلمى', 'Salma'],
  ['ياسمين', 'Yasmin', 'Yasmine'],
  ['رانيا', 'Rania'],
  ['هالة', 'Hala'],
  ['غادة', 'Ghada'],
  ['منال', 'Manal'],
  ['أمل', 'Amal'],
  ['إيناس', 'Enas', 'Inas'],
  ['نشوى', 'Nashwa'],
  ['كريستين', 'Christine', 'Cristina'],
  ['مايكل', 'Michael'],
  ['ديفيد', 'David'],
  ['جون', 'John'],
  ['مارك', 'Mark'],
  ['أندرو', 'Andrew'],
  ['بولا', 'Bola', 'Paula'],
  ['كيرلس', 'Kyrillos', 'Kyrillous'],
  ['شنودة', 'Shenouda'],
  ['مكرم', 'Makram'],
  ['ناجي', 'Nagy', 'Naji'],
  ['رؤوف', 'Raouf', 'Raof'],
  ['فؤاد', 'Fouad', 'Fuad'],
  ['منير', 'Mounir', 'Munir'],
  ['سميرة', 'Samira'],
  ['نادية', 'Nadia', 'Nadya'],
  ['ليلى', 'Layla', 'Leila', 'Laila'],
  ['لينا', 'Lina', 'Leena'],
  ['خديجة', 'Khadija'],
  ['عائشة', 'Aisha', 'Ayesha'],
  ['زينب', 'Zeinab', 'Zainab'],
  ['مروة', 'Marwa'],
  ['رحاب', 'Rehab'],
  ['سوزان', 'Suzan', 'Susan'],
  ['هناء', 'Hanaa', 'Hana'],
  ['وفاء', 'Wafaa', 'Wafa'],
  ['صفاء', 'Safaa', 'Safa'],
  ['علاء', 'Alaa'],
  ['بهاء', 'Bahaa'],
  ['ضياء', 'Diaa', 'Deyaa'],
  ['ثناء', 'Thanaa'],
  ['رجاء', 'Ragaa', 'Raja'],
  ['سناء', 'Sanaa'],
  ['ابتسام', 'Ebtesam', 'Ibtisam'],
  ['انتصار', 'Entesar', 'Intisar'],
  ['اعتماد', 'Etemad', 'Itimad'],
  ['حنان', 'Hanan'],
  ['جيهان', 'Gihan', 'Jihan'],
  ['إلهام', 'Elham', 'Ilham'],
  ['أحلام', 'Ahlam'],
  ['إسراء', 'Esraa', 'Israa'],
  ['آلاء', 'Alaa'],
  ['شروق', 'Shorouk', 'Shurouq'],
  ['بسمة', 'Basma'],
  ['نرمين', 'Nermeen', 'Nermine'],
  ['داليا', 'Dalia', 'Dalya'],
  ['نهى', 'Noha', 'Nuha'],
  ['لمياء', 'Lamiaa', 'Lamia'],
  ['أماني', 'Amany', 'Amani'],
  ['تهاني', 'Tahany', 'Tahani'],
  ['عبده', 'Abdo'],
  ['عباس', 'Abbas'],
  ['حمادة', 'Hamada'],
  ['حمودة', 'Hamouda'],
  ['شريف', 'Sherif'],
  ['مدحت', 'Medhat', 'Midhat'],
  ['عصام', 'Essam', 'Isam'],
  ['هيثم', 'Haitham', 'Haytham'],
  ['معتز', 'Moataz', 'Motaz', 'Muataz'],
  ['معتصم', 'Moatasem', 'Motazem'],
  ['بشير', 'Bashir'],
  ['نذير', 'Nazir'],
  ['منذر', 'Monzer', 'Munzir'],
  ['أسامة', 'Osama', 'Usama'],
  ['بلال', 'Bilal'],
  ['أنس', 'Anas'],
  ['زياد', 'Ziad', 'Ziyad'],
  ['سيف', 'Seif', 'Saif'],
  ['آدم', 'Adam'],
  ['ياسين', 'Yassin', 'Yasin'],
  ['حمزة', 'Hamza'],
  ['طلعت', 'Talaat'],
  ['رفعت', 'Refaat', 'Rifaat'],
  ['عزمي', 'Azmy', 'Azmi'],
  ['حلمي', 'Helmy', 'Hilmi'],
  ['فهمي', 'Fahmy', 'Fahmi'],
  ['زكي', 'Zaki', 'Zaky'],
  ['شوقي', 'Shawky', 'Shawqi'],
  ['لطفي', 'Lotfy', 'Lutfi'],
  ['وجدي', 'Wagdy', 'Wajdi'],
  ['يسري', 'Yousry', 'Yosry'],
  ['قدري', 'Kadry', 'Qadri'],
  ['بدري', 'Badry'],
  ['حسني', 'Hosny', 'Husni'],
  ['أنور', 'Anwar'],
  ['أكرم', 'Akram'],
  ['أدهم', 'Adham'],
  ['أمجد', 'Amgad', 'Amjad'],
  ['أمير', 'Amir', 'Ameer'],
  ['أميرة', 'Amira'],
  ['منى', 'Mona'],
  ['هند', 'Hind'],
  ['رشا', 'Rasha'],
  ['رشاد', 'Rashad'],
  ['راشد', 'Rashed', 'Rashid'],
  ['سالم', 'Salem', 'Salim'],
  ['سليم', 'Selim', 'Saleem'],
  ['كامل', 'Kamel', 'Kamil'],
  ['فاروق', 'Farouk', 'Farooq'],
  ['شاكر', 'Shaker', 'Shakir'],
  ['صابر', 'Saber', 'Sabir'],
  ['جابر', 'Gaber', 'Jaber'],
  ['حاتم', 'Hatem', 'Hatam'],
  ['عاصم', 'Assem', 'Asem'],
  ['باسل', 'Basel', 'Basil'],
  ['واسل', 'Wasel'],
  ['فارس', 'Fares', 'Faris'],
  ['نادر', 'Nader', 'Nadir'],
  ['ماجد', 'Maged', 'Majid'],
  ['خالد', 'Khaled'],
  ['وليد', 'Walid'],
  ['سعيد', 'Saeed'],
  ['حميد', 'Hamid', 'Hameed'],
  ['رشيد', 'Rashid'],
  ['وحيد', 'Wahid', 'Waheed'],
  ['فريد', 'Farid', 'Fareed'],
  ['مجيد', 'Magid', 'Majid'],
  ['سعد', 'Saad'],
  ['سعدي', 'Saady'],
  ['حمد', 'Hamad'],
  ['حامد', 'Hamed', 'Hamid'],
  ['محمود', 'Mahmoud'],
  ['مسعود', 'Masoud', 'Masud'],
  ['مبروك', 'Mabrouk'],
  ['منصور', 'Mansour', 'Mansur'],
  ['نصور', 'Nassour'],
  ['عبد', 'Abd', 'Abdel', 'Abdul'],
  ['الله', 'Allah'],
  ['الرحمن', 'Rahman'],
  ['الدين', 'Eldin', 'El Din', 'Al Din'],
  ['نور الدين', 'Noureddin', 'Nour El Din'],
  ['صلاح الدين', 'Salaheldin', 'Salah El Din'],
  ['علاء الدين', 'Alaaeldin'],
  ['حسام الدين', 'Hossameldin'],
  ['سيف الدين', 'Seifeldin'],
  ['زين الدين', 'Zeineddin'],
  ['بهاء الدين', 'Bahaaeldin'],
  ['شمس الدين', 'Shamseldin'],
];

export function normalizeNameForMatch(text) {
  return String(text || '')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/ـ/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Raw tokens with the definite article dropped (السيد -> سيد,
// El Sayed / Al-Sayed -> sayed), compounds merged (عبد الله, Abdel Rahman).
function rawTokens(text) {
  const parts = normalizeNameForMatch(text).split(' ').filter(Boolean);
  const merged = [];
  for (let i = 0; i < parts.length; i += 1) {
    const w = parts[i];
    const next = parts[i + 1];
    if ((w === 'عبد' || w === 'abd' || w === 'abdel' || w === 'abdul') && next) {
      merged.push(`${w} ${next}`);
      i += 1;
    } else if ((w === 'el' || w === 'al') && next && next.length >= 3) {
      merged.push(next);
      i += 1;
    } else {
      merged.push(w);
    }
  }
  return merged
    .map((w) => (w.length > 3 && w.startsWith('ال') && !w.includes(' ') ? w.slice(2) : w))
    .filter((w) => w.length >= 2);
}

// normalized spelling -> canonical (Arabic) name
const CANONICAL = new Map();
for (const group of NAME_ALIASES) {
  const canonical = rawTokens(group[0]).join(' ');
  for (const spelling of group) {
    CANONICAL.set(rawTokens(spelling).join(' '), canonical);
  }
}
// Joined compound spellings: عبدالله / عبد الرحمن written as one word.
CANONICAL.set('عبدالله', 'عبد الله');
CANONICAL.set('عبدالرحمن', 'عبد الرحمن');
CANONICAL.set('عبدالحميد', 'عبد الحميد');
CANONICAL.set('عبدالعزيز', 'عبد العزيز');

function canonicalToken(token) {
  return CANONICAL.get(token) || token;
}

export function canonicalNameTokens(text) {
  return rawTokens(text).map(canonicalToken);
}

// Phonetic consonant skeleton, shared by Arabic and Latin spellings:
// محمد / Mohamed / Mohammed / Muhammad -> mhmd, بيتر / Peter -> btr.
const ARABIC_SKELETON = {
  ب: 'b', ت: 't', ث: 't', ج: 'g', ح: 'h', خ: 'x', د: 'd', ذ: 'd',
  ر: 'r', ز: 'z', س: 's', ش: 'S', ص: 's', ض: 'd', ط: 't', ظ: 'z',
  غ: 'G', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h',
};
export function phoneticKey(token) {
  const w = String(token || '');
  if (/[؀-ۿ]/.test(w)) {
    let out = '';
    for (let i = 0; i < w.length; i += 1) {
      const ch = w[i];
      if (ch === ' ') { out += ' '; continue; }
      if (ARABIC_SKELETON[ch]) { out += ARABIC_SKELETON[ch]; continue; }
      if (i === 0 && (ch === 'ا' || ch === 'ع')) out += 'a';
      else if (i === 0 && ch === 'ي') out += 'y';
      else if (i === 0 && ch === 'و') out += 'w';
      // medial ا و ي ع ء are vowels/glides here: dropped
    }
    return out.replace(/\s+/g, ' ').trim();
  }
  let s = w.toLowerCase()
    .replace(/sh/g, 'S').replace(/kh/g, 'x').replace(/gh/g, 'G')
    .replace(/th/g, 't').replace(/dh/g, 'd').replace(/ph/g, 'f')
    .replace(/ck/g, 'k').replace(/q/g, 'k').replace(/c/g, 'k')
    .replace(/p/g, 'b').replace(/j/g, 'g').replace(/v/g, 'f');
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === ' ') { out += ' '; continue; }
    if ('aeiou'.includes(ch)) {
      if (i === 0) out += 'a';
      continue;
    }
    if (ch === 'y') {
      if (i === 0) out += 'y';
      continue;
    }
    if (ch === 'h' && i === s.length - 1 && out.length > 1) continue;
    out += ch;
  }
  return out.replace(/(.)\1+/g, '$1').replace(/\s+/g, ' ').trim();
}

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}

function tokenScore(queryToken, contactToken) {
  if (queryToken === contactToken) return 3;
  const qk = phoneticKey(queryToken);
  const ck = phoneticKey(contactToken);
  if (qk && qk === ck) return 2;
  if (qk.length >= 3 && ck.length >= 3 && editDistance(qk, ck) <= 1) return 1;
  return 0;
}

// Match a name (voice command) or an appointment title (card buttons)
// against synced contacts. Returns contacts sorted best-first with a
// score; empty when nothing plausibly matches. A strong full-name
// match drops weaker first-name-only matches, so «محمد سمير» does not
// also offer every other Mohamed, while «محمد» alone offers them all.
export function matchContacts(query, contacts) {
  const queryTokens = canonicalNameTokens(query);
  if (!queryTokens.length || !contacts || !contacts.length) return [];
  const scored = [];
  for (const c of contacts) {
    if (!c || !c.name || !c.numbers || !c.numbers.length) continue;
    const contactTokens = canonicalNameTokens(c.name);
    if (!contactTokens.length) continue;
    let score = 0;
    if (contactTokens.join(' ') === queryTokens.join(' ')) {
      score = 100 + contactTokens.length;
    } else if (contactTokens.every((w) => queryTokens.includes(w))) {
      score = 90 + contactTokens.length; // title contains the full name
    } else if (queryTokens.every((w) => contactTokens.includes(w))) {
      score = 85 + queryTokens.length; // spoken name is part of the saved name
    } else {
      // Phonetic / fuzzy: every spoken token sounds like a saved token.
      const perToken = queryTokens.map((q) => Math.max(
        ...contactTokens.map((w) => tokenScore(q, w)),
      ));
      if (perToken.every((s) => s >= 2)) score = 70 + queryTokens.length;
      else if (perToken.every((s) => s >= 1)) score = 55 + queryTokens.length;
      else if (queryTokens.length > 1 && tokenScore(queryTokens[0], contactTokens[0]) >= 2) {
        // Title like «زيارة محمد» / «اكلم عمرو»: first name only.
        score = 50;
      } else if (queryTokens.length === 1 && tokenScore(queryTokens[0], contactTokens[0]) >= 1) {
        score = 45;
      }
    }
    if (score) scored.push({ ...c, score });
  }
  const sorted = scored.sort((a, b) => b.score - a.score);
  const strong = sorted.filter((c) => c.score >= 85);
  return (strong.length ? strong : sorted).slice(0, 8);
}
