// Offline prayer-time calculation (no internet, no API key).
// Solar-position algorithm in the PrayTimes tradition: from the date and
// the coordinates we derive Fajr, Sunrise, Dhuhr, Asr, Maghrib and Isha
// using each country's customary calculation angles. Coordinates come
// from the device GPS when the user allows it (so Port Said gets Port
// Said times, not Cairo's); otherwise the capital's coordinates are
// used and times can differ by a few minutes in far-away cities.
// Ramadan-specific rules (Morocco's clock change, Makkah's 120-minute
// Isha) are not applied.

export const COUNTRIES = [
  { code: 'EG', nameAr: 'مصر', nameEn: 'Egypt', cityAr: 'القاهرة', cityEn: 'Cairo', lat: 30.0444, lng: 31.2357, tz: 2, fajr: 19.5, isha: 17.5, timeZone: 'Africa/Cairo' },
  { code: 'SA', nameAr: 'السعودية', nameEn: 'Saudi Arabia', cityAr: 'الرياض', cityEn: 'Riyadh', lat: 24.7136, lng: 46.6753, tz: 3, fajr: 18.5, ishaMinutes: 90, timeZone: 'Asia/Riyadh' },
  { code: 'AE', nameAr: 'الإمارات', nameEn: 'UAE', cityAr: 'دبي', cityEn: 'Dubai', lat: 25.2048, lng: 55.2708, tz: 4, fajr: 18.2, isha: 18.2, timeZone: 'Asia/Dubai' },
  { code: 'KW', nameAr: 'الكويت', nameEn: 'Kuwait', cityAr: 'مدينة الكويت', cityEn: 'Kuwait City', lat: 29.3759, lng: 47.9774, tz: 3, fajr: 18, isha: 17.5, timeZone: 'Asia/Kuwait' },
  { code: 'QA', nameAr: 'قطر', nameEn: 'Qatar', cityAr: 'الدوحة', cityEn: 'Doha', lat: 25.2854, lng: 51.5310, tz: 3, fajr: 18, ishaMinutes: 90, timeZone: 'Asia/Qatar' },
  { code: 'JO', nameAr: 'الأردن', nameEn: 'Jordan', cityAr: 'عمّان', cityEn: 'Amman', lat: 31.9454, lng: 35.9284, tz: 3, fajr: 18, isha: 18, timeZone: 'Asia/Amman' },
  { code: 'MA', nameAr: 'المغرب', nameEn: 'Morocco', cityAr: 'الرباط', cityEn: 'Rabat', lat: 34.0209, lng: -6.8416, tz: 1, fajr: 19, isha: 17, timeZone: 'Africa/Casablanca' },
  { code: 'DZ', nameAr: 'الجزائر', nameEn: 'Algeria', cityAr: 'الجزائر', cityEn: 'Algiers', lat: 36.7538, lng: 3.0588, tz: 1, fajr: 18, isha: 17, timeZone: 'Africa/Algiers' },
  { code: 'TN', nameAr: 'تونس', nameEn: 'Tunisia', cityAr: 'تونس', cityEn: 'Tunis', lat: 36.8065, lng: 10.1815, tz: 1, fajr: 18, isha: 18, timeZone: 'Africa/Tunis' },
  { code: 'IQ', nameAr: 'العراق', nameEn: 'Iraq', cityAr: 'بغداد', cityEn: 'Baghdad', lat: 33.3152, lng: 44.3661, tz: 3, fajr: 18, isha: 17, timeZone: 'Asia/Baghdad' },
  { code: 'SY', nameAr: 'سوريا', nameEn: 'Syria', cityAr: 'دمشق', cityEn: 'Damascus', lat: 33.5138, lng: 36.2765, tz: 3, fajr: 18, isha: 17, timeZone: 'Asia/Damascus' },
  { code: 'LB', nameAr: 'لبنان', nameEn: 'Lebanon', cityAr: 'بيروت', cityEn: 'Beirut', lat: 33.8938, lng: 35.5016, tz: 2, fajr: 18, isha: 17, timeZone: 'Asia/Beirut' },
  { code: 'PS', nameAr: 'فلسطين', nameEn: 'Palestine', cityAr: 'القدس', cityEn: 'Jerusalem', lat: 31.7683, lng: 35.2137, tz: 2, fajr: 18, isha: 17, timeZone: 'Asia/Hebron' },
  { code: 'OM', nameAr: 'عُمان', nameEn: 'Oman', cityAr: 'مسقط', cityEn: 'Muscat', lat: 23.5880, lng: 58.3829, tz: 4, fajr: 18, isha: 18, timeZone: 'Asia/Muscat' },
  { code: 'BH', nameAr: 'البحرين', nameEn: 'Bahrain', cityAr: 'المنامة', cityEn: 'Manama', lat: 26.2285, lng: 50.5860, tz: 3, fajr: 18, isha: 18, timeZone: 'Asia/Bahrain' },
  { code: 'YE', nameAr: 'اليمن', nameEn: 'Yemen', cityAr: 'صنعاء', cityEn: 'Sanaa', lat: 15.3694, lng: 44.1910, tz: 3, fajr: 18, isha: 17, timeZone: 'Asia/Aden' },
  { code: 'LY', nameAr: 'ليبيا', nameEn: 'Libya', cityAr: 'طرابلس', cityEn: 'Tripoli', lat: 32.8966, lng: 13.1938, tz: 2, fajr: 18.5, isha: 18.5, timeZone: 'Africa/Tripoli' },
  { code: 'SD', nameAr: 'السودان', nameEn: 'Sudan', cityAr: 'الخرطوم', cityEn: 'Khartoum', lat: 15.5007, lng: 32.5599, tz: 2, fajr: 18, isha: 17, timeZone: 'Africa/Khartoum' },
];

export const PRAYER_KEYS = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
export const PRAYER_NAMES = {
  ar: { fajr: 'الفجر', sunrise: 'الشروق', dhuhr: 'الظهر', asr: 'العصر', maghrib: 'المغرب', isha: 'العشاء' },
  en: { fajr: 'Fajr', sunrise: 'Sunrise', dhuhr: 'Dhuhr', asr: 'Asr', maghrib: 'Maghrib', isha: 'Isha' },
};

export function countryByCode(code) {
  return COUNTRIES.find((c) => c.code === code) || COUNTRIES[0];
}

// Auto-detect from the device time zone, then the locale region.
export function detectCountryCode() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const byTz = COUNTRIES.find((c) => c.timeZone === tz);
    if (byTz) return byTz.code;
    if (tz === 'Asia/Gaza') return 'PS';
    if (tz === 'Asia/Jerusalem' || tz === 'Asia/Tel_Aviv') return 'PS';
  } catch (e) {}
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale || '';
    const region = String(locale).split('-')[1];
    if (region && COUNTRIES.some((c) => c.code === region.toUpperCase())) {
      return region.toUpperCase();
    }
  } catch (e) {}
  return 'EG';
}

// Egypt observes DST (UTC+3) from the last Friday of April to the last
// Thursday of October; Lebanon/Palestine similarly shift in summer.
function tzOffsetFor(country, date) {
  const y = date.getFullYear();
  const m = date.getMonth(); // 0-based
  if (country.code === 'EG') {
    const lastFridayApril = new Date(y, 3, 30 - ((new Date(y, 3, 30).getDay() + 2) % 7));
    const lastThursdayOct = new Date(y, 9, 31 - ((new Date(y, 9, 31).getDay() + 3) % 7));
    return date >= lastFridayApril && date < lastThursdayOct ? 3 : 2;
  }
  if (country.code === 'LB' || country.code === 'PS') {
    // Rough summer shift; exact switch dates vary by decree.
    return m >= 2 && m <= 9 ? 3 : 2;
  }
  return country.tz;
}

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const fixAngle = (a) => ((a % 360) + 360) % 360;
const fixHour = (h) => ((h % 24) + 24) % 24;

function julianDay(y, m, d) {
  if (m <= 2) { y -= 1; m += 12; }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
}

// Sun declination (degrees) and equation of time (hours) for a Julian day.
function sunPosition(jd) {
  const D = jd - 2451545.0;
  const g = fixAngle(357.529 + 0.98560028 * D);
  const q = fixAngle(280.459 + 0.98564736 * D);
  const L = fixAngle(q + 1.915 * Math.sin(g * D2R) + 0.020 * Math.sin(2 * g * D2R));
  const e = 23.439 - 0.00000036 * D;
  const RA = fixHour(Math.atan2(Math.cos(e * D2R) * Math.sin(L * D2R), Math.cos(L * D2R)) * R2D / 15);
  const decl = Math.asin(Math.sin(e * D2R) * Math.sin(L * D2R)) * R2D;
  const eqt = q / 15 - RA;
  return { decl, eqt: eqt > 12 ? eqt - 24 : eqt < -12 ? eqt + 24 : eqt };
}

// Hours from solar noon for the sun to reach `angle` degrees below the
// horizon (negative angle = above, used for Asr altitude).
function hourAngle(angle, lat, decl) {
  const cosH = (-Math.sin(angle * D2R) - Math.sin(lat * D2R) * Math.sin(decl * D2R))
    / (Math.cos(lat * D2R) * Math.cos(decl * D2R));
  if (cosH < -1 || cosH > 1) return NaN;
  return Math.acos(cosH) * R2D / 15;
}

// Returns { fajr, sunrise, dhuhr, asr, maghrib, isha } as Date objects
// (absolute instants) for the given local calendar date in that country.
export function prayerTimesFor(country, date, location) {
  const lat = location && Number.isFinite(location.lat) ? location.lat : country.lat;
  const lng = location && Number.isFinite(location.lng) ? location.lng : country.lng;
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const tz = tzOffsetFor(country, date);
  const jd = julianDay(y, m, d) - lng / (15 * 24);
  const { decl, eqt } = sunPosition(jd);
  const noon = fixHour(12 - eqt); // solar noon, UTC-ish frame before lng/tz
  const midDay = noon + tz - lng / 15; // local clock time of Dhuhr

  const fajr = midDay - hourAngle(country.fajr, lat, decl);
  const sunrise = midDay - hourAngle(0.833, lat, decl);
  const maghrib = midDay + hourAngle(0.833, lat, decl);
  // Asr (majority/Shafi'i): shadow = object height + noon shadow.
  const asrAlt = Math.atan(1 / (1 + Math.tan(Math.abs(lat - decl) * D2R))) * R2D;
  const asr = midDay + hourAngle(-asrAlt, lat, decl);
  const isha = country.ishaMinutes
    ? maghrib + country.ishaMinutes / 60
    : midDay + hourAngle(country.isha, lat, decl);

  const toDate = (hours) => new Date(Date.UTC(y, m - 1, d) + (hours - tz) * 3600000);
  return {
    fajr: toDate(fajr),
    sunrise: toDate(sunrise),
    dhuhr: toDate(midDay),
    asr: toDate(asr),
    maghrib: toDate(maghrib),
    isha: toDate(isha),
  };
}

// Manual area fallback (Settings): if GPS does not settle, the user can
// pick their city by hand. Automatic GPS remains the default.
export const MANUAL_CITIES = [
  { countryCode: 'EG', nameAr: 'القاهرة', nameEn: 'Cairo', lat: 30.0444, lng: 31.2357 },
  { countryCode: 'EG', nameAr: 'الجيزة', nameEn: 'Giza', lat: 30.0131, lng: 31.2089 },
  { countryCode: 'EG', nameAr: 'الإسكندرية', nameEn: 'Alexandria', lat: 31.2001, lng: 29.9187 },
  { countryCode: 'EG', nameAr: 'بورسعيد', nameEn: 'Port Said', lat: 31.2653, lng: 32.3019 },
  { countryCode: 'EG', nameAr: 'الإسماعيلية', nameEn: 'Ismailia', lat: 30.5965, lng: 32.2715 },
  { countryCode: 'EG', nameAr: 'السويس', nameEn: 'Suez', lat: 29.9668, lng: 32.5498 },
  { countryCode: 'EG', nameAr: 'المنصورة', nameEn: 'Mansoura', lat: 31.0409, lng: 31.3785 },
  { countryCode: 'EG', nameAr: 'طنطا', nameEn: 'Tanta', lat: 30.7865, lng: 31.0004 },
  { countryCode: 'EG', nameAr: 'الزقازيق', nameEn: 'Zagazig', lat: 30.5877, lng: 31.5020 },
  { countryCode: 'EG', nameAr: 'بنها', nameEn: 'Benha', lat: 30.4667, lng: 31.1837 },
  { countryCode: 'EG', nameAr: 'شبين الكوم', nameEn: 'Shebin El Kom', lat: 30.5549, lng: 31.0124 },
  { countryCode: 'EG', nameAr: 'دمنهور', nameEn: 'Damanhur', lat: 31.0341, lng: 30.4682 },
  { countryCode: 'EG', nameAr: 'كفر الشيخ', nameEn: 'Kafr El Sheikh', lat: 31.1107, lng: 30.9388 },
  { countryCode: 'EG', nameAr: 'دمياط', nameEn: 'Damietta', lat: 31.4175, lng: 31.8144 },
  { countryCode: 'EG', nameAr: 'المحلة الكبرى', nameEn: 'Mahalla', lat: 30.9766, lng: 31.1669 },
  { countryCode: 'EG', nameAr: 'الفيوم', nameEn: 'Faiyum', lat: 29.3084, lng: 30.8428 },
  { countryCode: 'EG', nameAr: 'بني سويف', nameEn: 'Beni Suef', lat: 29.0661, lng: 31.0994 },
  { countryCode: 'EG', nameAr: 'المنيا', nameEn: 'Minya', lat: 28.1099, lng: 30.7503 },
  { countryCode: 'EG', nameAr: 'أسيوط', nameEn: 'Asyut', lat: 27.1809, lng: 31.1837 },
  { countryCode: 'EG', nameAr: 'سوهاج', nameEn: 'Sohag', lat: 26.5570, lng: 31.6948 },
  { countryCode: 'EG', nameAr: 'قنا', nameEn: 'Qena', lat: 26.1642, lng: 32.7267 },
  { countryCode: 'EG', nameAr: 'الأقصر', nameEn: 'Luxor', lat: 25.6872, lng: 32.6396 },
  { countryCode: 'EG', nameAr: 'أسوان', nameEn: 'Aswan', lat: 24.0889, lng: 32.8998 },
  { countryCode: 'EG', nameAr: 'الغردقة', nameEn: 'Hurghada', lat: 27.2579, lng: 33.8116 },
  { countryCode: 'EG', nameAr: 'شرم الشيخ', nameEn: 'Sharm El Sheikh', lat: 27.9158, lng: 34.3300 },
  { countryCode: 'EG', nameAr: 'العريش', nameEn: 'Arish', lat: 31.1325, lng: 33.7984 },
  { countryCode: 'EG', nameAr: 'مرسى مطروح', nameEn: 'Marsa Matruh', lat: 31.3543, lng: 27.2373 },
  ...COUNTRIES.filter((c) => c.code !== 'EG').map((c) => ({
    countryCode: c.code, nameAr: c.cityAr, nameEn: c.cityEn, lat: c.lat, lng: c.lng,
  })),
];
