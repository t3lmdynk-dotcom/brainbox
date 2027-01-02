import React, { useState, useEffect, useRef } from 'react';
import {
  Alert, StyleSheet, Text, View, TouchableOpacity, TextInput, Image,
  ScrollView, Modal, StatusBar, ImageBackground, I18nManager, Animated, Dimensions,
  Platform, Vibration, Linking, AppState
} from 'react-native';
// Android 15+ draws edge to edge; RN's own SafeAreaView is iOS-only.
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Audio } from 'expo-av';
import notifee, {
  AndroidImportance, AndroidCategory, AndroidVisibility,
  TriggerType, AlarmType, EventType, AndroidNotificationSetting, AuthorizationStatus,
} from '@notifee/react-native';
import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import mobileAds, { RewardedAd, RewardedAdEventType, AdEventType, TestIds } from 'react-native-google-mobile-ads';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Contacts from 'expo-contacts';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth, initializeAuth, getReactNativePersistence, onAuthStateChanged,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut,
  sendPasswordResetEmail, GoogleAuthProvider, signInWithCredential
} from 'firebase/auth';
import { analyzeCommand as parseCommand, dateLabel } from './commandParser';
import { diffTriggers, findConflicts, offsetFromCreation, createAlarmQueue, PREFIX } from './alarmPlan';
import VoiceConfirmSheet from './VoiceConfirmSheet';
import { matchContacts, normalizeNameForMatch } from './contactMatch';
import {
  getFirestore, initializeFirestore, memoryLocalCache, memoryLruGarbageCollector,
  collection, updateDoc, deleteDoc, doc, setDoc,
  query, where, onSnapshot, serverTimestamp, increment
} from 'firebase/firestore';

I18nManager.allowRTL(true);

// ---- Full-screen reminder alarms (Notifee) ----
const ALARM_CHANNEL_ID = 'brainbox-alarms-v2'; // v2: bell ringtone (channels are immutable)
const REMINDER_CHANNEL_ID = 'brainbox-reminders-v1';

async function ensureAlarmChannel() {
  if (Platform.OS !== 'android') return ALARM_CHANNEL_ID;
  return notifee.createChannel({
    id: ALARM_CHANNEL_ID,
    name: 'BrainBox reminders',
    importance: AndroidImportance.HIGH,
    sound: 'alarm',
    vibration: true,
    vibrationPattern: [300, 600, 300, 600],
    visibility: AndroidVisibility.PUBLIC,
    bypassDnd: true,
  });
}

async function ensureReminderChannel() {
  if (Platform.OS !== 'android') return REMINDER_CHANNEL_ID;
  return notifee.createChannel({
    id: REMINDER_CHANNEL_ID,
    name: 'BrainBox appointment reminders',
    importance: AndroidImportance.DEFAULT,
    sound: 'default',
    vibration: true,
    visibility: AndroidVisibility.PUBLIC,
  });
}

// Exact-alarm trigger: fires at the timestamp, never before it. Falls back
// to inexact only if the exact-alarm permission has not been granted yet.
async function createExactTrigger(notification, timestamp) {
  try {
    return await notifee.createTriggerNotification(notification, {
      type: TriggerType.TIMESTAMP,
      timestamp,
      alarmManager: { type: AlarmType.SET_EXACT_AND_ALLOW_WHILE_IDLE },
    });
  } catch (e) {
    return notifee.createTriggerNotification(notification, {
      type: TriggerType.TIMESTAMP,
      timestamp,
      alarmManager: { type: AlarmType.SET_AND_ALLOW_WHILE_IDLE },
    });
  }
}

// Normal heads-up reminder (used 30 and 5 minutes before the appointment).
async function scheduleReminderNotification({ id, title, body, timestamp, data }) {
  const channelId = await ensureReminderChannel();
  return createExactTrigger({
    ...(id ? { id } : {}),
    title,
    body,
    data: { type: 'reminder', title, body, time: String(timestamp), ...(data || {}) },
    android: {
      channelId,
      importance: AndroidImportance.DEFAULT,
      category: AndroidCategory.REMINDER,
      visibility: AndroidVisibility.PUBLIC,
      sound: 'default',
      pressAction: { id: 'default', launchActivity: 'default' },
    },
    ios: { sound: 'default', foregroundPresentationOptions: { alert: true, badge: true, sound: true } },
  }, timestamp);
}

// Schedules the at-time alarm: fires at the exact timestamp (never early),
// plays the alarm sound, vibrates, and launches the app full-screen.
async function scheduleAlarmNotification({ id, title, body, timestamp, data }) {
  const channelId = await ensureAlarmChannel();
  const notification = {
    ...(id ? { id } : {}),
    title,
    body,
    data: { type: 'alarm', title, body, time: String(timestamp), ...(data || {}) },
    android: {
      channelId,
      importance: AndroidImportance.HIGH,
      category: AndroidCategory.ALARM,
      visibility: AndroidVisibility.PUBLIC,
      sound: 'alarm',
      vibrationPattern: [300, 600, 300, 600, 300, 600],
      ongoing: true,
      autoCancel: false,
      loopSound: true,
      showTimestamp: true,
      timestamp,
      pressAction: { id: 'default', launchActivity: 'default' },
      fullScreenAction: { id: 'default', launchActivity: 'default' },
    },
    ios: { sound: 'default', foregroundPresentationOptions: { alert: true, badge: true, sound: true } },
  };
  return createExactTrigger(notification, timestamp);
}

// 12-hour clock label, e.g. "7:05 مساءً" / "7:05 PM". Accepts a Date or
// an "HH:MM" 24-hour string (the stored appointment format).
function formatTime12(value, lang) {
  let h; let min;
  if (value instanceof Date) { h = value.getHours(); min = value.getMinutes(); }
  else {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    if (!m) return String(value || '');
    h = parseInt(m[1], 10); min = parseInt(m[2], 10);
  }
  const period = lang === 'en' ? (h < 12 ? 'AM' : 'PM') : (h < 12 ? 'صباحًا' : 'مساءً');
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(min).padStart(2, '0')} ${period}`;
}

// ---- Client follow-up, contacts matching, daily summary ----
// Contacts are read on-device only and never uploaded. Name matching
// (Arabic spoken vs English saved names and vice versa) lives in
// contactMatch.js and is shared by card buttons and voice commands.
function intlDigits(number) {
  let d = String(number || '').replace(/[^0-9+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  // Egyptian local mobile 01xxxxxxxxx -> 20 1xxxxxxxxx for WhatsApp.
  if (/^01[0-9]{9}$/.test(d)) d = `20${d.slice(1)}`;
  return d;
}

// ---- Google Contacts sync (People API, read-only, on-device cache) ----
// With the user's permission we read their Google account contacts and
// merge them with device contacts for call/WhatsApp matching. The app
// never creates or edits Google contacts. Nothing goes to our server;
// the merged list is cached only in AsyncStorage on this device.
const GOOGLE_CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts.readonly';
const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GOOGLE_CONTACTS_CACHE_KEY = 'brainbox-google-contacts-v1';
const GOOGLE_CONTACTS_ENABLED_KEY = 'brainbox-google-contacts-enabled';
function contactKey(c) {
  const num = intlDigits(c && c.numbers && c.numbers[0]);
  return `${normalizeNameForMatch(c && c.name)}|${num}`;
}
function mergeContacts(deviceRows, googleRows) {
  const seen = new Set();
  const out = [];
  for (const c of [...(googleRows || []), ...(deviceRows || [])]) {
    if (!c || !c.name || !c.numbers || !c.numbers.length) continue;
    const key = contactKey(c);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}
async function peopleApi(accessToken, path, options = {}) {
  const res = await fetch(`https://people.googleapis.com/v1/${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let body = null;
  try { body = await res.json(); } catch (e) {}
  if (!res.ok) {
    const err = new Error(`people-api-${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}
function personToContact(person) {
  const names = (person && person.names) || [];
  const phones = (person && person.phoneNumbers) || [];
  const name = (names[0] && (names[0].displayName || names[0].unstructuredName)) || '';
  const numbers = phones.map((ph) => ph.canonicalForm || ph.value || '').filter(Boolean);
  if (!name || !numbers.length) return null;
  return {
    id: person.resourceName || `google-${normalizeNameForMatch(name)}`,
    resourceName: person.resourceName || '',
    etag: person.etag || '',
    name,
    numbers,
    source: 'google',
  };
}
async function fetchGoogleContacts(accessToken) {
  const rows = [];
  let pageToken = '';
  do {
    const qs = new URLSearchParams({
      personFields: 'names,phoneNumbers',
      pageSize: '1000',
      sortOrder: 'FIRST_NAME_ASCENDING',
    });
    if (pageToken) qs.set('pageToken', pageToken);
    const body = await peopleApi(accessToken, `people/me/connections?${qs.toString()}`);
    for (const person of (body && body.connections) || []) {
      const row = personToContact(person);
      if (row) rows.push(row);
    }
    pageToken = (body && body.nextPageToken) || '';
  } while (pageToken);
  return rows;
}

// Absolute date of a stored appointment: createdAt day + dayOffset at time24.
function appointmentDate(ap) {
  if (ap && typeof ap.triggerAt === 'number') return new Date(ap.triggerAt);
  const created = ap && ap.createdAt && typeof ap.createdAt.seconds === 'number'
    ? new Date(ap.createdAt.seconds * 1000) : new Date();
  const d = new Date(created.getFullYear(), created.getMonth(), created.getDate());
  d.setDate(d.getDate() + (Number(ap && ap.dayOffset) || 0));
  const m = /^(\d{1,2}):(\d{2})/.exec(String((ap && (ap.time24 || ap.time)) || '09:00'));
  d.setHours(m ? parseInt(m[1], 10) : 9, m ? parseInt(m[2], 10) : 0, 0, 0);
  return d;
}
const DAILY_ID_PREFIX = 'brainbox-daily-';
// Local 8am summary of today's appointments, for today
// (if still ahead) and tomorrow. Re-scheduled whenever data changes, so
// the text is fresh. This is the in-app version until WhatsApp Business
// sending is set up.
async function rescheduleDailySummary({ enabled, appointments, lang }) {
  try {
    const ids = await notifee.getTriggerNotificationIds();
    const old = (ids || []).filter((id) => String(id).startsWith(DAILY_ID_PREFIX));
    if (old.length) await notifee.cancelTriggerNotifications(old).catch(() => {});
  } catch (e) {}
  if (!enabled) return;
  const channelId = await ensureReminderChannel();
  for (let offset = 0; offset <= 1; offset += 1) {
    const day = new Date();
    day.setDate(day.getDate() + offset);
    day.setHours(8, 0, 0, 0);
    if (day.getTime() <= Date.now()) continue;
    const sameDay = (appointments || [])
      .map((ap) => ({ ap, when: appointmentDate(ap) }))
      .filter(({ when }) => when.getFullYear() === day.getFullYear()
        && when.getMonth() === day.getMonth() && when.getDate() === day.getDate())
      .sort((a, b) => a.when - b.when);
    const first = sameDay.length
      ? (lang === 'en'
        ? ` First: ${sameDay[0].ap.title} at ${formatTime12(sameDay[0].when, lang)}.`
        : ` أولهم: ${sameDay[0].ap.title} الساعة ${formatTime12(sameDay[0].when, lang)}.`)
      : '';
    const stamp = `${day.getFullYear()}${String(day.getMonth() + 1).padStart(2, '0')}${String(day.getDate()).padStart(2, '0')}`;
    await createExactTrigger({
      id: `${DAILY_ID_PREFIX}${stamp}`,
      title: lang === 'en' ? '☀️ Your day at a glance' : '☀️ ملخص يومك',
      body: lang === 'en'
        ? `You have ${sameDay.length} appointments today.${first}`
        : `عندك ${sameDay.length} مواعيد النهاردة.${first}`,
      data: { type: 'daily', time: String(day.getTime()) },
      android: {
        channelId,
        importance: AndroidImportance.DEFAULT,
        category: AndroidCategory.REMINDER,
        visibility: AndroidVisibility.PUBLIC,
        sound: 'default',
        pressAction: { id: 'default', launchActivity: 'default' },
      },
      ios: { sound: 'default', foregroundPresentationOptions: { alert: true, badge: true, sound: true } },
    }, day.getTime()).catch(() => {});
  }
}

// Required by Notifee: registered at top level. When the alarm fires with
// the app closed/backgrounded, the full-screen intent only launches
// MainActivity — getInitialNotification does not reliably carry the alarm
// in that path, so persist it here; the UI picks it up on mount/foreground
// and shows the alarm screen instead of the normal app.
const PENDING_ALARM_KEY = 'brainbox-pending-alarm';
notifee.onBackgroundEvent(async ({ type, detail }) => {
  try {
    const n = detail && detail.notification;
    if (!n || !n.data) return;
    if (n.data.type === 'adhan' || String(n.id || '').startsWith('brainbox-adhan-')) {
      if (n.id) await notifee.cancelNotification(n.id).catch(() => {});
      return;
    }
    if (n.data.type !== 'alarm') return;
    if (type === EventType.DELIVERED || type === EventType.PRESS || type === EventType.ACTION_PRESS) {
      await AsyncStorage.setItem(PENDING_ALARM_KEY, JSON.stringify({
        id: n.id,
        type: n.data.type,
        appointmentId: n.data.appointmentId || '',
        test: n.data.test === '1',
        title: n.data.title || n.title || '',
        body: n.data.body || n.body || '',
        time: Number(n.data.time) || Date.now(),
        savedAt: Date.now(),
      }));
    }
  } catch (e) {}
});

const firebaseConfig = {
  apiKey: "AIzaSyBHnevCzykFzsone7v1fwiPcFNTpMEk05A",
  authDomain: "brainbox-new-2cb38.firebaseapp.com",
  projectId: "brainbox-new-2cb38",
  storageBucket: "brainbox-new-2cb38.firebasestorage.app",
  messagingSenderId: "575899552046",
  appId: "1:575899552046:web:5e5b4d695d12057d3092bf"
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
// Persist the session in AsyncStorage. getAuth() alone keeps auth state in
// memory on React Native, so the user was signed out (app "exited" to the
// login screen) whenever the app restarted — e.g. after losing internet.
let auth;
try {
  auth = initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) });
} catch (e) {
  auth = getAuth(app); // already initialized (fast refresh)
}
// Firestore cache: the JS SDK's persistentLocalCache needs IndexedDB, which
// React Native/Hermes does not provide, so enabling it would break reads.
// Instead: an in-session memory cache (unlimited LRU) so listeners keep
// serving data and queue writes offline, PLUS an AsyncStorage snapshot
// cache (below) so appointments/profile survive app restarts offline.
// Queued writes sync automatically when connectivity returns.
let db;
try {
  db = initializeFirestore(app, {
    localCache: memoryLocalCache({ garbageCollector: memoryLruGarbageCollector({ cacheSizeBytes: 104857600 }) }),
  });
} catch (e) {
  db = getFirestore(app);
}

// Never let a network hiccup kill the app: swallow unhandled promise
// rejections caused by connectivity, keep the default handler for the rest.
if (typeof global !== 'undefined' && global.ErrorUtils && global.ErrorUtils.setGlobalHandler) {
  const defaultHandler = global.ErrorUtils.getGlobalHandler
    ? global.ErrorUtils.getGlobalHandler() : null;
  global.ErrorUtils.setGlobalHandler((error, isFatal) => {
    const msg = String((error && error.message) || error || '');
    const networkish = /network|offline|unavailable|firestore|auth\/network|ERR_INTERNET|connection/i.test(msg);
    if (networkish && !isFatal) return;
    if (defaultHandler) defaultHandler(error, isFatal);
  });
}

// ---- AsyncStorage snapshot cache (offline-first data) ----
const cacheKey = (uid, kind) => `brainbox-cache-${kind}-${uid}`;
function cacheSave(uid, kind, value) {
  if (!uid) return;
  AsyncStorage.setItem(cacheKey(uid, kind), JSON.stringify(value)).catch(() => {});
}
async function cacheLoad(uid, kind) {
  try {
    const raw = await AsyncStorage.getItem(cacheKey(uid, kind));
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
// Firestore Timestamps are not JSON-safe; keep {seconds, nanoseconds}.
function plainDoc(d) {
  const out = { id: d.id };
  const data = d.data();
  Object.keys(data).forEach((k) => {
    const v = data[k];
    out[k] = (v && typeof v.toMillis === 'function')
      ? { seconds: v.seconds, nanoseconds: v.nanoseconds }
      : v;
  });
  return out;
}
const ADMIN_EMAIL = 't3lmdynk@gmail.com';
// International dialing codes for the supported countries (phone sign-in).
const DIAL_CODES = {
  EG: '20', SA: '966', AE: '971', KW: '965', QA: '974', JO: '962',
  MA: '212', DZ: '213', TN: '216', IQ: '964', SY: '963', LB: '961',
  PS: '970', OM: '968', BH: '973', YE: '967', LY: '218', SD: '249',
};
const DIAL_COUNTRIES = [
  ['EG', 'مصر', 'Egypt'], ['SA', 'السعودية', 'Saudi Arabia'],
  ['AE', 'الإمارات', 'UAE'], ['KW', 'الكويت', 'Kuwait'],
  ['QA', 'قطر', 'Qatar'], ['JO', 'الأردن', 'Jordan'],
  ['MA', 'المغرب', 'Morocco'], ['DZ', 'الجزائر', 'Algeria'],
  ['TN', 'تونس', 'Tunisia'], ['IQ', 'العراق', 'Iraq'],
  ['SY', 'سوريا', 'Syria'], ['LB', 'لبنان', 'Lebanon'],
  ['PS', 'فلسطين', 'Palestine'], ['OM', 'عُمان', 'Oman'],
  ['BH', 'البحرين', 'Bahrain'], ['YE', 'اليمن', 'Yemen'],
  ['LY', 'ليبيا', 'Libya'], ['SD', 'السودان', 'Sudan'],
].map(([code, nameAr, nameEn]) => ({ code, nameAr, nameEn }));
function detectDialCountryCode() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const byTz = {
      'Africa/Cairo': 'EG', 'Asia/Riyadh': 'SA', 'Asia/Dubai': 'AE',
      'Asia/Kuwait': 'KW', 'Asia/Qatar': 'QA', 'Asia/Amman': 'JO',
      'Africa/Casablanca': 'MA', 'Africa/Algiers': 'DZ', 'Africa/Tunis': 'TN',
      'Asia/Baghdad': 'IQ', 'Asia/Damascus': 'SY', 'Asia/Beirut': 'LB',
      'Asia/Hebron': 'PS', 'Asia/Gaza': 'PS', 'Asia/Muscat': 'OM',
      'Asia/Bahrain': 'BH', 'Asia/Aden': 'YE', 'Africa/Tripoli': 'LY',
      'Africa/Khartoum': 'SD',
    };
    if (byTz[tz]) return byTz[tz];
    const locale = Intl.DateTimeFormat().resolvedOptions().locale || '';
    const region = (locale.split('-')[1] || '').toUpperCase();
    if (DIAL_CODES[region]) return region;
  } catch (e) {}
  return 'EG';
}
const GOLD = '#F5B82E';
const GOLD_DARK = '#D99B1E';

// Approved app background: dark charcoal with subtle golden circuit traces
// at the edges and a soft golden glow (light ivory twin for day mode).
// One shared lightweight image behind every screen.
function AppBackground({ dark = true, style, children }) {
  return (
    <ImageBackground
      source={dark ? require('./assets/bg-dark.png') : require('./assets/bg-light.png')}
      style={[{ flex: 1, backgroundColor: dark ? '#0A0906' : '#FAF7F0' }, style]}
      resizeMode="cover"
    >
      {children}
    </ImageBackground>
  );
}
const extra = (Constants.expoConfig && Constants.expoConfig.extra) || {};
const GOOGLE_WEB_CLIENT_ID = extra.googleWebClientId || '';
const GOOGLE_CONFIGURED = Boolean(GOOGLE_WEB_CLIENT_ID);
if (GOOGLE_CONFIGURED) {
  GoogleSignin.configure({ webClientId: GOOGLE_WEB_CLIENT_ID, offlineAccess: false });
}

// ---- BrainBox business model ----
// Free app: new users start with a 50-voice trial. After that, +10 voice
// credits per rewarded video, or unlimited for 100 EGP / 6 months.
const FREE_TRIAL_CREDITS = 50;
const REWARDED_CREDITS = 10;
const UNLIMITED_PRICE_EGP = 100;
const UNLIMITED_MONTHS = 6;
// TODO (Mohamed): replace with the real AdMob rewarded unit ID from the
// AdMob console (app.json > expo.extra.admobRewardedUnitId). Until then the
// Google test ad unit is used, so ads show but earn nothing.
const REWARDED_AD_UNIT_ID = extra.admobRewardedUnitId || TestIds.REWARDED;

function LogoName({ size = 34, fontSize = 21 }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Image source={require('./assets/logo.png')} style={{ width: size, height: size }} resizeMode="contain" />
      <Text style={{ fontSize, fontWeight: '900' }}>
        <Text style={{ color: '#FFFFFF' }}>Brain</Text>
        <Text style={{ color: GOLD }}>Box</Text>
      </Text>
    </View>
  );
}


const STRINGS = {
  ar: {
    slogan: 'اتكلم وإحنا نفكّرك',
    daySlogan: 'يومك.. تحت السيطرة',
    micPerm: 'الميكروفون', micPermDesc: 'عشان تسجل مواعيدك بصوتك.',
    permGranted: 'مفعّل ✓', permTapEnable: 'اضغط للتفعيل',
    loginSub: 'مساعدك الصوتي لتنظيم مواعيدك',
    email: 'البريد الإلكتروني', password: 'كلمة المرور',
    signIn: 'تسجيل الدخول', signUp: 'إنشاء حساب جديد', or: 'أو',
    google: 'Use Google account', forgot: 'نسيت كلمة المرور؟',
    haveAccount: 'لديك حساب؟ ', newUser: 'مستخدم جديد؟ ',
    doSignIn: 'سجل دخول', doSignUp: 'أنشئ حساب',
    home: 'الرئيسية', appointments: 'مواعيدي', analysis: 'تحليل الأداء',
    account: 'الحساب والباقات', settings: 'الإعدادات', speakNow: 'تحدث الآن',
    summary: (a) => `لديك ${a} مواعيد اليوم`,
    holdToCancel: 'اضغط مطولًا', editTitle: 'تعديل الميعاد', saveEdit: 'حفظ التعديل', dayWord: 'اليوم', hourWord: 'الساعة', minuteWord: 'الدقيقة',
    hourHint: 'الساعة بتلف 24 ساعة، خد بالك من صباحًا/مساءً', pastTime: 'الوقت ده فات، اختار وقت جاي.', editFailed: 'التعديل مااتحفظش.',
    conflict: (x) => `⚠️ قريب من: ${x}`, saveAnyway: 'سجّل برضه',
    testAlarm: 'جرّب المنبه (بعد دقيقة)', testTitle: 'تجربة المنبه', testHint: 'اقفل الشاشة، المنبه هيرن بعد دقيقة.',
    healthNotif: 'الإشعارات', healthExact: 'المنبه الدقيق', healthBattery: 'توفير البطارية مش مقيّد التطبيق', healthCheck: 'افحص إعدادات المنبه',
    healthFailed: 'مقدرناش نظبط المنبه. راجع الإعدادات.',
    deleteTitle: 'مسح الميعاد', deleteMessage: (x) => `تمسح «${x}»؟ المنبه بتاعه هيتلغي.`, deleteConfirm: 'امسح',
    choosePeriod: 'اختار: الصبح ولا بالليل؟',
    hint1: 'سجل فكرتك أو نتيجة زيارتك خلال 10 ثوانٍ',
    hint2: 'وسنحوّلها إلى موعد أو متابعة عميل',
    tapRecord: 'اضغط للتسجيل', listening: 'بيسمعك... اضغط للإيقاف',
    open: 'مفتوح', appointment: 'موعد', title: 'العنوان',
    timePh: 'الوقت 5:30 مساءً', cancel: 'إلغاء', confirmSave: 'تأكيد وحفظ',
    writeIdea: 'اكتب فكرتك (مثال: فكرني كمان ساعة عندي متابعة)',
    tomorrow: 'بكرة', dayAfter: 'بعد بكرة', inDays: (n) => `بعد ${n} أيام`, todayWord: 'النهاردة',
    am: 'صباحًا', pm: 'مساءً',
    completionRate: 'نسبة المواعيد المؤكدة', apptVisit: 'موعد / زيارة',
    confirmedAppts: 'مواعيد مؤكدة', upcomingAppts: 'مواعيد جاية', todayAppts: 'مواعيد اليوم',
    currentPlan: 'الباقة الحالية', basic: 'الأساسية', voiceBalance: 'رصيد الفويس',
    unlimited: 'غير محدود',
    plansSoon: 'الدفع هيتفعّل قريبًا، وتقدر دلوقتي تزوّد رصيدك بمشاهدة فيديو.',
    freeTrial: 'التطبيق مجاني، وأول تجربة ليك 50 فويس. كل أمر صوتي بيخصم 1 فويس.',
    watchAdBtn: 'شاهد فيديو +10 فويس',
    watchAdDesc: 'شاهد فيديو إعلاني كامل وخد 10 فويس إضافية.',
    unlimitedPlan: 'الاشتراك المفتوح',
    unlimitedDesc: 'فويس غير محدود لمدة 6 شهور.',
    priceEgp: '100 جنيه / 6 شهور',
    subscribeBtn: 'اشترك دلوقتي',
    paymentSoon: 'الدفع هيتفعّل قريبًا. لحد ما يشتغل، تقدر تزوّد رصيدك بمشاهدة فيديو +10 فويس.',
    subActive: 'اشتراكك المفتوح شغال',
    subUntil: (d) => `ينتهي في ${d}`,
    subNone: 'مش مشترك في الباقة المفتوحة.',
    adLoading: 'بنجهز الفيديو...',
    adRewarded: 'مبروك! اتضاف 10 فويس لرصيدك 🎉',
    adNotReady: 'الفيديو مش جاهز دلوقتي، حاول تاني بعد شوية.',
    adNoReward: 'المشاهدة ما كملتش، فما اتضافتش فويس.',
    outOfVoiceTitle: 'خلصت الفويس',
    outOfVoiceMsg: 'شاهد فيديو وخد +10 فويس، أو اشترك في الباقة المفتوحة 100 جنيه لمدة 6 شهور.',
    appLanguage: 'اللغة', appTheme: 'المظهر',
    darkMode: 'وضع ليلي (Black & Gold)', lightMode: 'وضع نهاري (Ivory & Gold)',
    hello: 'أهلاً', manageUsers: 'إدارة المستخدمين', logout: 'تسجيل خروج',
    giftMsg: (n) => `مبروك! جالك ${n} فويس هدية إضافية من التطبيق 🎉`,
    claimGift: 'استلام الهدية ✨', token: 'توكن', sendGift: 'إرسال هدية',
    notifBody: (time) => `موعدك الآن (${time})`,
    errWrong: 'الإيميل أو كلمة المرور غلط، راجعهم وحاول تاني.',
    errInUse: 'الإيميل ده مسجل قبل كده، سجل دخول بدل إنشاء حساب.',
    errWeak: 'كلمة المرور ضعيفة، خليها 6 حروف أو أكتر.',
    errInvalidEmail: 'صيغة الإيميل مش صح.',
    errNetwork: 'مشكلة في الاتصال بالإنترنت، حاول تاني.',
    errTooMany: 'محاولات كتير، استنى شوية وحاول تاني.',
    errDiffCred: 'الحساب ده مسجل بطريقة دخول تانية، ادخل بالإيميل وكلمة المرور.',
    errGeneric: 'حصلت مشكلة، حاول تاني.',
    googleNotSetup: 'دخول جوجل لسه محتاج إعداد من الإدارة، ادخل بالإيميل دلوقتي.',
    playServices: 'خدمات جوجل بلاي مش متاحة على الجهاز ده، ادخل بالإيميل.',
    googleFailed: 'دخول جوجل ما كملش، حاول تاني.',
    enterEmailFirst: 'اكتب إيميلك الأول وبعدين اضغط نسيت كلمة المرور.',
    resetSent: 'بعتنا لك رابط تغيير كلمة المرور على إيميلك.',
    noVoice: 'خلصت الفويس المتاح. شاهد فيديو +10 فويس أو اشترك في الباقة المفتوحة عشان تكمل.',
    noVoiceShort: 'خلصت الفويس المتاح.', writeTitle: 'اكتب عنوان الأول.',
    termsTitle: 'شروط الاستخدام وسياسة الخصوصية',
    termsAgreeCheck: 'قرأت شروط الاستخدام وسياسة الخصوصية وأوافق عليها',
    termsAgreeBtn: 'موافقة ومتابعة',
    termsSections: [
      ['استخدام التطبيق', 'BrainBox مساعد لتنظيم مواعيدك والتذكير بها. أنت مسؤول عن صحة البيانات التي تدخلها وعن مراجعة مواعيدك المهمة بنفسك.'],
      ['الحساب', 'حافظ على سرية بيانات دخولك، وأنت مسؤول عن أي نشاط يتم من حسابك.'],
      ['التنبيهات', 'نذكّرك قبل موعدك بـ30 دقيقة وبـ5 دقائق، وفي الموعد نفسه يظهر تنبيه بملء الشاشة بصوت. يعمل التذكير على جهازك في الموعد الذي تحدده. قد يتأثر التنبيه بإعدادات البطارية أو وضع عدم الإزعاج أو إيقاف إذن التنبيهات في جهازك.'],
      ['الخصوصية', 'نحفظ بريدك الإلكتروني ومواعيدك في حسابك على Firebase لتشغيل التطبيق ومزامنة بياناتك. رقم التليفون الذي تدخله لتفعيل مزامنة أرقام الهاتف يتحفظ في حسابك عشان ملخص اليوم وعروض BrainBox على واتساب. لو فعّلت مزامنة جهات الاتصال، الأسماء والأرقام بتتقرأ على جهازك ومن حساب جوجل بتاعك بإذنك عشان زرار الاتصال والواتساب، والتطبيق لا يضيف ولا يعدّل أي جهة اتصال على حساب جوجل، ومفيش حاجة بتترفع على سيرفرنا. لو فعّلت النسخة الاحتياطية، مواعيدك بتتحفظ في ملف على Google Drive بتاعك. يتحول كلامك إلى نص بخدمة التعرف الصوتي في جهازك، ولا نبيع بياناتك لأي جهة. قد تظهر إعلانات فيديو اختيارية من Google AdMob لزيادة رصيد الفويس.'],
      ['حدود المسؤولية', 'يُقدَّم التطبيق كما هو، ولا نتحمل مسؤولية أي ضرر ناتج عن فوات موعد أو خطأ في إدخال البيانات.'],
      ['تعديل الشروط', 'قد نحدّث هذه الشروط عند تطوير التطبيق، وسنطلب موافقتك من جديد عند أي تغيير جوهري.'],
    ],
    alarmNow: 'موعدك الآن', confirmAlarm: 'تأكيد', postponeAlarm: 'تأجيل', cancelAlarm: 'إلغاء',
    snoozeMinutes: (n) => `${n} دقائق`,
    reminderBefore: (n, time) => `موعدك بعد ${n} دقيقة (${time})`,
    confirmedBadge: 'مؤكد ✓',
    offlineNeedNet: 'مفيش إنترنت دلوقتي. العملية دي محتاجة نت، جرب لما الاتصال يرجع.',
    offlineSaved: 'اتحفظ على جهازك، وهيتزامن لما النت يرجع.',
    dialCode: 'كود الاتصال الدولي',
    phone: 'رقم التليفون',
    phonePh: '01xxxxxxxxx',
    phoneRequiredSync: 'اكتب رقم تليفونك الأول عشان تفعّل المزامنة.',
    phoneInvalid: 'اكتب رقم تليفون صحيح (أرقام بس، وممكن تبدأ بـ +).',
    followUp: 'متابعة', followUpTitle: 'متابعة العميل',
    followUpFor: (name) => `تعمل متابعة لـ«${name}» إمتى؟`,
    followUpTomorrow: 'بكرة', followUpWeek: 'بعد أسبوع', followUpCustom: 'تاريخ تاني',
    followUpDatePh: 'التاريخ: 10/1 أو 2027-01-10', followUpTimePh: 'الوقت 5:30 مساءً',
    followUpSave: 'سجّل المتابعة', followUpSkip: 'مش دلوقتي',
    followUpSaved: (when) => `اتسجلت المتابعة ${when} ✓`,
    followUpBadDate: 'اكتب تاريخ صحيح زي 10/1.',
    callBtn: 'اتصال', whatsappBtn: 'واتساب',
    chooseContact: 'اختار العميل',
    contactSyncOff: 'فعّل مزامنة أرقام الهاتف من الإعدادات برقم تليفونك الأول، وبعدين قول اتصلي بالاسم.',
    contactNotFound: (name) => `مش لاقي «${name}» في أرقامك المتزامنة. جرّب الاسم زي ما هو متسجل.`,
    callingContact: (name) => `بنتصل بـ${name}...`,
    openingWhatsapp: (name) => `بنفتح واتساب ${name}...`,
    contactsTitle: 'مزامنة أرقام الهاتف',
    contactsDenied: 'الإذن اترفض. تقدر تفعّله من إعدادات التطبيق في جهازك.',
    googleContactsFailed: 'مزامنة جوجل ما كملتش، حاول تاني.',
    googleContactsApiOff: 'خدمة جهات اتصال جوجل (People API) لسه مش مفعّلة على مشروع التطبيق. فعّلها من Google Cloud Console وحاول تاني.',
    googleContactsBusy: 'بنزامن جهات اتصال جوجل...',
    dailySummary: 'ملخص اليوم',
    dailySummaryDesc: 'إشعار كل يوم 8 الصبح بمواعيد اليوم.',
    backupTitle: 'حفظ نسخة احتياطية على Google Drive',
    driveBackupBtn: 'احفظ نسخة احتياطية على Google Drive',
    driveBackupBusy: 'بنحفظ النسخة على Google Drive...',
    driveBackupDone: (name) => `اتحفظت النسخة على Google Drive باسم ${name} ✓`,
    driveBackupFailed: 'الحفظ على Google Drive ما كملش، حاول تاني.',
    driveBackupApiOff: 'خدمة Google Drive API لسه مش مفعّلة على مشروع التطبيق. فعّلها من Google Cloud Console وحاول تاني.',
    weeklyTitle: 'إحصائيات الأسبوع',
    weeklyConfirmed: 'مواعيد اتأكدت',
    weeklyFollowUps: 'متابعات',
    weeklyUpcoming: 'مواعيد جاية (7 أيام)',
    weeklyTotal: 'مواعيد الأسبوع',
    weeklyApptsPerDay: 'المواعيد كل يوم',
    weekDays: ['السبت', 'الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة'],
  },
  en: {
    slogan: 'Speak, and we will remind you',
    daySlogan: 'Your day.. under control',
    micPerm: 'Microphone', micPermDesc: 'To record your appointments by voice.',
    permGranted: 'Enabled ✓', permTapEnable: 'Tap to enable',
    loginSub: 'Your voice assistant for appointments',
    email: 'Email', password: 'Password',
    signIn: 'Sign In', signUp: 'Create New Account', or: 'or',
    google: 'Use Google account', forgot: 'Forgot password?',
    haveAccount: 'Already have an account? ', newUser: 'New user? ',
    doSignIn: 'Sign in', doSignUp: 'Create account',
    home: 'Home', appointments: 'Appointments', analysis: 'Performance',
    account: 'Account & Plans', settings: 'Settings', speakNow: 'Speak Now',
    summary: (a) => `You have ${a} appointments today`,
    holdToCancel: 'Press and hold', editTitle: 'Edit appointment', saveEdit: 'Save changes', dayWord: 'Day', hourWord: 'Hour', minuteWord: 'Minute',
    hourHint: 'Hours run through 24; check AM/PM', pastTime: 'That time has passed.', editFailed: 'The change was not saved.',
    conflict: (x) => `⚠️ Close to: ${x}`, saveAnyway: 'Save anyway',
    testAlarm: 'Test alarm (in 1 minute)', testTitle: 'Alarm test', testHint: 'Lock the screen; it rings in one minute.',
    healthNotif: 'Notifications', healthExact: 'Exact alarms', healthBattery: 'Battery saver not restricting', healthCheck: 'Check alarm settings',
    healthFailed: 'Could not set the alarm. Check settings.',
    deleteTitle: 'Delete appointment', deleteMessage: (x) => `Delete "${x}"? Its alarm will be cancelled.`, deleteConfirm: 'Delete',
    choosePeriod: 'Choose AM or PM',
    hint1: 'Record your idea or visit result in 10 seconds',
    hint2: 'We will turn it into an appointment or client follow-up',
    tapRecord: 'Tap to record', listening: 'Listening... tap to stop',
    open: 'Open', appointment: 'Appointment', title: 'Title',
    timePh: 'Time 5:30 PM', cancel: 'Cancel', confirmSave: 'Confirm & Save',
    writeIdea: 'Write your idea (e.g. remind me in an hour, I have a follow-up)',
    tomorrow: 'Tomorrow', dayAfter: 'Day after tomorrow', inDays: (n) => `In ${n} days`, todayWord: 'Today',
    am: 'AM', pm: 'PM',
    completionRate: 'Confirmed appointments rate', apptVisit: 'Appointments / visits',
    confirmedAppts: 'Confirmed', upcomingAppts: 'Upcoming', todayAppts: "Today's appointments",
    currentPlan: 'Current plan', basic: 'Basic', voiceBalance: 'Voice balance',
    unlimited: 'Unlimited',
    plansSoon: 'Payment is coming soon. For now you can top up by watching a video.',
    freeTrial: 'The app is free, with a 50-voice trial. Each voice command uses 1 credit.',
    watchAdBtn: 'Watch video +10 voice',
    watchAdDesc: 'Watch a full rewarded video and get 10 extra voice credits.',
    unlimitedPlan: 'Unlimited plan',
    unlimitedDesc: 'Unlimited voice credits for 6 months.',
    priceEgp: '100 EGP / 6 months',
    subscribeBtn: 'Subscribe now',
    paymentSoon: 'Payment will be enabled soon. Until then, top up by watching a video for +10 voice credits.',
    subActive: 'Your unlimited plan is active',
    subUntil: (d) => `Ends on ${d}`,
    subNone: 'You are not on the unlimited plan.',
    adLoading: 'Loading video...',
    adRewarded: 'Congrats! 10 voice credits were added 🎉',
    adNotReady: 'The video is not ready right now. Try again in a bit.',
    adNoReward: 'The video was not completed, so no credits were added.',
    outOfVoiceTitle: 'Out of voice credits',
    outOfVoiceMsg: 'Watch a video for +10 voice credits, or subscribe to unlimited for 100 EGP / 6 months.',
    appLanguage: 'Language', appTheme: 'Appearance',
    darkMode: 'Dark mode (Black & Gold)', lightMode: 'Light mode (Ivory & Gold)',
    hello: 'Hello', manageUsers: 'Manage Users', logout: 'Log Out',
    giftMsg: (n) => `Congrats! You received ${n} extra voice credits 🎉`,
    claimGift: 'Claim gift ✨', token: 'tokens', sendGift: 'Send Gift',
    notifBody: (time) => `Your appointment is now (${time})`,
    errWrong: 'Wrong email or password. Please check and try again.',
    errInUse: 'This email is already registered. Sign in instead.',
    errWeak: 'Password is too weak. Use at least 6 characters.',
    errInvalidEmail: 'Invalid email format.',
    errNetwork: 'Network problem. Please try again.',
    errTooMany: 'Too many attempts. Wait a bit and try again.',
    errDiffCred: 'This account uses a different sign-in method. Use email and password.',
    errGeneric: 'Something went wrong. Please try again.',
    googleNotSetup: 'Google sign-in still needs admin setup. Use email for now.',
    playServices: 'Google Play services are not available on this device. Use email.',
    googleFailed: 'Google sign-in did not complete. Please try again.',
    enterEmailFirst: 'Enter your email first, then tap Forgot password.',
    resetSent: 'We sent a password reset link to your email.',
    noVoice: 'You are out of voice credits. Watch a video for +10 or subscribe to unlimited.',
    noVoiceShort: 'You are out of voice credits.', writeTitle: 'Write a title first.',
    termsTitle: 'Terms of Use & Privacy Policy',
    termsAgreeCheck: 'I have read and agree to the Terms of Use and Privacy Policy',
    termsAgreeBtn: 'Agree & Continue',
    termsSections: [
      ['Using the app', 'BrainBox helps you organize your appointments and reminds you about them. You are responsible for the accuracy of your data and for double-checking important appointments yourself.'],
      ['Your account', 'Keep your sign-in details private. You are responsible for any activity under your account.'],
      ['Reminders', 'We remind you 30 and 5 minutes before your appointment, with a full-screen sound alarm at the appointment time. Reminders fire on your device at the time you set. Battery settings, Do Not Disturb, or disabled notification permissions on your device may affect them.'],
      ['Privacy', 'We store your email and appointments in your Firebase account to run the app and sync your data. The phone number you enter to enable contacts sync is saved to your account for your daily summary and BrainBox offers on WhatsApp. If you enable contacts sync, names and numbers are read on your device and from your Google account with your permission for the call/WhatsApp buttons; the app never adds or edits contacts in your Google account, and nothing is uploaded to our server. If you enable backup, your appointments are saved to a file on your own Google Drive. Speech is converted to text by your device speech service. We never sell your data. Optional Google AdMob rewarded videos may be shown to top up voice credits.'],
      ['Liability', 'The app is provided as is. We are not liable for damages resulting from a missed appointment or incorrect data entry.'],
      ['Changes', 'We may update these terms as the app evolves, and we will ask for your agreement again after any material change.'],
    ],
    alarmNow: 'Your appointment is now', confirmAlarm: 'Confirm', postponeAlarm: 'Postpone', cancelAlarm: 'Cancel',
    snoozeMinutes: (n) => `${n} min`,
    reminderBefore: (n, time) => `Your appointment is in ${n} minutes (${time})`,
    confirmedBadge: 'Confirmed ✓',
    offlineNeedNet: 'No internet right now. This needs a connection — try again when you are back online.',
    offlineSaved: 'Saved on your device; it will sync when you reconnect.',
    dialCode: 'International dialing code',
    phone: 'Phone number',
    phonePh: '01xxxxxxxxx',
    phoneRequiredSync: 'Enter your phone number first to enable sync.',
    phoneInvalid: 'Enter a valid phone number (digits only, may start with +).',
    followUp: 'Follow-up', followUpTitle: 'Client follow-up',
    followUpFor: (name) => `When should we follow up with "${name}"?`,
    followUpTomorrow: 'Tomorrow', followUpWeek: 'In a week', followUpCustom: 'Another date',
    followUpDatePh: 'Date: 10/1 or 2027-01-10', followUpTimePh: 'Time 5:30 PM',
    followUpSave: 'Save follow-up', followUpSkip: 'Not now',
    followUpSaved: (when) => `Follow-up saved for ${when} ✓`,
    followUpBadDate: 'Enter a valid date like 10/1.',
    callBtn: 'Call', whatsappBtn: 'WhatsApp',
    chooseContact: 'Choose the client',
    contactSyncOff: 'Enable phone contacts sync in Settings with your phone number first, then say call and the name.',
    contactNotFound: (name) => `Could not find "${name}" in your synced contacts. Try the name as saved.`,
    callingContact: (name) => `Calling ${name}...`,
    openingWhatsapp: (name) => `Opening WhatsApp for ${name}...`,
    contactsTitle: 'Phone contacts sync',
    contactsDenied: 'Permission was denied. You can enable it in your device app settings.',
    googleContactsFailed: 'Google sync did not finish, try again.',
    googleContactsApiOff: 'The Google People API is not enabled yet for this app project. Enable it in Google Cloud Console and try again.',
    googleContactsBusy: 'Syncing Google contacts...',
    dailySummary: 'Daily summary',
    dailySummaryDesc: "A notification every day at 8 AM with today's appointments.",
    backupTitle: 'Save a backup to Google Drive',
    driveBackupBtn: 'Save a backup to Google Drive',
    driveBackupBusy: 'Saving the backup to Google Drive...',
    driveBackupDone: (name) => `Backup saved to Google Drive as ${name} ✓`,
    driveBackupFailed: 'Saving to Google Drive did not finish, try again.',
    driveBackupApiOff: 'The Google Drive API is not enabled yet for this app project. Enable it in Google Cloud Console and try again.',
    weeklyTitle: 'Weekly statistics',
    weeklyConfirmed: 'Confirmed appointments',
    weeklyFollowUps: 'Follow-ups',
    weeklyUpcoming: 'Upcoming (7 days)',
    weeklyTotal: 'Appointments this week',
    weeklyApptsPerDay: 'Appointments per day',
    weekDays: ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  },
};

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSignUp, setIsSignUp] = useState(false);
  const [authError, setAuthError] = useState('');
  const [profileName, setProfileName] = useState('');
  const [isDark, setIsDark] = useState(true);
  const [activeTab, setActiveTab] = useState('home');
  const [showDrawer, setShowDrawer] = useState(false);
  const [storedAppointments, setAppointments] = useState([]);
  // dayOffset is recomputed against today, so «النهاردة/بكرة» never go stale.
  const [serverConfirmed, setServerConfirmed] = useState(false);
  const alarmQueue = useRef(createAlarmQueue()).current;
  const todayKey = new Date().toDateString();
  const appointments = React.useMemo(() => {
    const today = new Date(todayKey).getTime();
    return storedAppointments.map((ap) => {
      const when = appointmentDate(ap);
      const day = new Date(when.getFullYear(), when.getMonth(), when.getDate()).getTime();
      return { ...ap, triggerAt: when.getTime(), dayOffset: Math.round((day - today) / 86400000) };
    });
  }, [storedAppointments, todayKey]);
  const [language, setLanguage] = useState(() => {
    try {
      const locale = Intl.DateTimeFormat().resolvedOptions().locale || '';
      return locale.toLowerCase().startsWith('ar') ? 'ar' : 'en';
    } catch (e) { return 'ar'; }
  });
  const t = STRINGS[language] || STRINGS.ar;
  const isRTL = language === 'ar';
  const dir = isRTL ? 'rtl' : 'ltr';
  const align = isRTL ? 'right' : 'left';
  // Explicit row direction: 'direction' alone does not flip rows on all devices,
  // so ordered rows start from the right in Arabic and from the left in English.
  const rowDir = isRTL ? 'row-reverse' : 'row';
  const changeLanguage = (lang) => {
    setLanguage(lang);
    AsyncStorage.setItem('brainbox-language', lang).catch(() => {});
  };
  useEffect(() => {
    AsyncStorage.getItem('brainbox-language').then((v) => {
      if (v === 'en' || v === 'ar') setLanguage(v);
    }).catch(() => {});
    NetInfo.fetch().then((st) => { if (st && st.isConnected) mobileAds().initialize().catch(() => {}); }).catch(() => {});
    AsyncStorage.getItem('brainbox-theme').then((v) => { if (v) setIsDark(v === 'dark'); }).catch(() => {});
    AsyncStorage.getItem('brainbox-dial-country').then((v) => {
      if (v && DIAL_CODES[v]) setDialCountryCode(v);
    }).catch(() => {});
    AsyncStorage.getItem('brainbox-phone').then((v) => { if (v) setPhoneInput(v); }).catch(() => {});
    AsyncStorage.getItem('brainbox-daily-summary').then((v) => { if (v) setDailySummary(v === '1'); }).catch(() => {});
  }, []);
  // Dialing code for the mandatory phone field that gates contacts sync.
  const [dialCountryCode, setDialCountryCode] = useState(() => detectDialCountryCode());
  const [showDialCodePicker, setShowDialCodePicker] = useState(false);
  const [phone, setPhone] = useState(''); // saved in Firestore profile
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneNotice, setPhoneNotice] = useState('');
  const [dailySummary, setDailySummary] = useState(true);
  const [contactsList, setContactsList] = useState([]);
  const [contactsGranted, setContactsGranted] = useState(false);
  const [contactsNotice, setContactsNotice] = useState('');
  const [googleContactsList, setGoogleContactsList] = useState([]);
  const [googleContactsOn, setGoogleContactsOn] = useState(false);
  const [googleContactsBusy, setGoogleContactsBusy] = useState(false);
  const [googleContactsNotice, setGoogleContactsNotice] = useState('');
  const [contactsSync, setContactsSync] = useState(false);
  const contactsSyncWantedRef = useRef(false);
  const [driveBackup, setDriveBackup] = useState(false);
  const [driveBackupBusy, setDriveBackupBusy] = useState(false);
  const [driveBackupNotice, setDriveBackupNotice] = useState('');
  const driveBackupRef = useRef(false);
  const driveBackupSigRef = useRef('');
  const allContacts = mergeContacts(contactsList, googleContactsList);
  const [contactPicker, setContactPicker] = useState(null); // {matches, action}
  const [followUpFor, setFollowUpFor] = useState(null); // {title}
  const [followUpChoice, setFollowUpChoice] = useState('tomorrow'); // tomorrow|week|custom
  const [followUpDateInput, setFollowUpDateInput] = useState('');
  const [followUpTimeInput, setFollowUpTimeInput] = useState('');
  const [isOnline, setIsOnline] = useState(true);
  const isOnlineRef = useRef(true);
  useEffect(() => {
    const apply = (state) => {
      const online = Boolean(state && state.isConnected && state.isInternetReachable !== false);
      isOnlineRef.current = online;
      setIsOnline(online);
    };
    NetInfo.fetch().then(apply).catch(() => {});
    const unsubNet = NetInfo.addEventListener(apply);
    return () => unsubNet();
  }, []);

  const [isAdmin, setIsAdmin] = useState(false);
  const [isVip, setIsVip] = useState(false);
  const [credits, setCredits] = useState(FREE_TRIAL_CREDITS);
  const [vipUntil, setVipUntil] = useState(null);
  const [adBusy, setAdBusy] = useState(false);
  const [planNotice, setPlanNotice] = useState('');
  const [showOutOfVoice, setShowOutOfVoice] = useState(false);
  const [notifsEnabled, setNotifsEnabled] = useState(true);
  const [giftAmount, setGiftAmount] = useState(0);
  const [allUsers, setAllUsers] = useState([]);
  const [giftInputs, setGiftInputs] = useState({});
  const [showAdminModal, setShowAdminModal] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const micPulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(micPulse, { toValue: 1, duration: isRecording ? 850 : 1800, useNativeDriver: true }),
        Animated.timing(micPulse, { toValue: 0, duration: isRecording ? 850 : 1800, useNativeDriver: true }),
      ])
    );
    pulse.start();
    return () => pulse.stop();
  }, [isRecording, micPulse]);
  const [transcript, setTranscript] = useState('');
  const [manualText, setManualText] = useState('');
  const [aiPreview, setAiPreview] = useState(null);
  const [notice, setNotice] = useState('');
  const [showTerms, setShowTerms] = useState(false); // terms live in Settings only
  const [showWelcome, setShowWelcome] = useState(true); // welcome splash on every launch
  const [permStatus, setPermStatus] = useState({ mic: false });
  const welcomeBar = useRef(new Animated.Value(0)).current;
  const [activeAlarm, setActiveAlarm] = useState(null);
  const [editing, setEditing] = useState(null); // {ap, title, when, error}
  const [alarmHealth, setAlarmHealth] = useState(null);
  const [followUpWarning, setFollowUpWarning] = useState('');
  const [showSnoozeOptions, setShowSnoozeOptions] = useState(false);
  const alarmSoundRef = useRef(null);
  const drawerAnim = useRef(new Animated.Value(0)).current;

  useSpeechRecognitionEvent('result', (event) => {
    const text = event.results[0]?.transcript || '';
    setTranscript(text);
    if (event.isFinal && text.trim()) {
      setIsRecording(false);
      analyzeCommand(text.trim());
    }
  });
  useSpeechRecognitionEvent('end', () => setIsRecording(false));

  useEffect(() => {
    (async () => {
      try {
        await notifee.requestPermission();
        await ensureAlarmChannel();
        await ensureReminderChannel();
        // 2.3.0 removed prayer alerts: cancel anything scheduled by older
        // versions and drop their stored settings, silently on update.
        try {
          const ids = await notifee.getTriggerNotificationIds();
          const legacy = (ids || []).filter((id) => String(id).startsWith('brainbox-adhan-'));
          if (legacy.length) await notifee.cancelTriggerNotifications(legacy).catch(() => {});
          const displayed = await notifee.getDisplayedNotifications();
          for (const d of displayed || []) {
            const n = d && d.notification;
            if (n && n.id && ((n.data && n.data.type === 'adhan')
              || String(n.id).startsWith('brainbox-adhan-'))) {
              await notifee.cancelNotification(n.id).catch(() => {});
            }
          }
          if (notifee.deleteChannel) await notifee.deleteChannel('brainbox-adhan-v1').catch(() => {});
        } catch (e) {}
        AsyncStorage.multiRemove([
          'brainbox-prayer-alerts', 'brainbox-prayer-settings',
          'brainbox-prayer-gps', 'brainbox-prayer-location',
          'brainbox-country', 'brainbox-setup-v2',
        ]).catch(() => {});
      } catch (e) {}
    })();
    const unsub = onAuthStateChanged(auth, (u) => {
      if (u) alarmQueue.resume();
      setUser(u);
      setAuthReady(true);
    }, () => {
      // Auth stream error (e.g. offline token refresh): keep the current
      // session and UI instead of crashing or signing the user out.
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Show the full-screen alarm UI whenever a reminder fires / is opened.
  // Sources, in order: foreground event, initial notification (press),
  // pending alarm saved by the background handler (full-screen launch),
  // and any alarm still displayed in the shade. Checked on mount and on
  // every return to foreground so the alarm is never lost and always
  // skips the welcome splash.
  useEffect(() => {
    const showAlarm = (alarm) => {
      if (!alarm || !alarm.title || alarm.type === 'adhan') return;
      setShowWelcome(false);
      setShowSnoozeOptions(false);
      setActiveAlarm(alarm);
    };
    const showFrom = (notification) => {
      if (!notification || !notification.data) return;
      if (notification.data.type === 'adhan'
        || String(notification.id || '').startsWith('brainbox-adhan-')) {
        if (notification.id) notifee.cancelNotification(notification.id).catch(() => {});
        return;
      }
      if (notification.data.type !== 'alarm') return;
      showAlarm({
        id: notification.id,
        type: notification.data.type,
        appointmentId: notification.data.appointmentId || '',
        test: notification.data.test === '1',
        title: notification.data.title || notification.title || '',
        body: notification.data.body || notification.body || '',
        time: Number(notification.data.time) || Date.now(),
      });
    };
    const checkPending = async () => {
      try {
        const raw = await AsyncStorage.getItem(PENDING_ALARM_KEY);
        if (raw) {
          const pending = JSON.parse(raw);
          // Only resurrect a recent alarm (fired within the last 30 min).
          if (pending && pending.type !== 'adhan' && Date.now() - (pending.savedAt || pending.time || 0) < 30 * 60000) {
            showAlarm(pending);
            return;
          }
          await AsyncStorage.removeItem(PENDING_ALARM_KEY).catch(() => {});
        }
      } catch (e) {}
      try {
        const displayed = await notifee.getDisplayedNotifications();
        const alarms = (displayed || [])
          .map((d) => d.notification)
          .filter((n) => n && n.data && n.data.type === 'alarm')
          .sort((a, b) => (Number(b.data.time) || 0) - (Number(a.data.time) || 0));
        if (alarms.length) showFrom(alarms[0]);
      } catch (e) {}
    };
    notifee.getInitialNotification().then((initial) => {
      if (initial && initial.notification && initial.notification.data && initial.notification.data.type === 'alarm') {
        showFrom(initial.notification);
      } else {
        checkPending();
      }
    }).catch(() => { checkPending(); });
    const unsubscribe = notifee.onForegroundEvent(({ type, detail }) => {
      if (type === EventType.DELIVERED || type === EventType.PRESS || type === EventType.ACTION_PRESS) {
        showFrom(detail.notification);
      }
    });
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') checkPending();
    });
    return () => { unsubscribe(); appStateSub.remove(); };
  }, []);

  // Bell + vibration while the appointment alarm screen is up
  // (auto-silence after 2 minutes; confirm/snooze/cancel stops it).
  useEffect(() => {
    if (!activeAlarm) return undefined;
    let cancelled = false;
    Vibration.vibrate([0, 600, 400, 600, 400], true);
    (async () => {
      try {
        await Audio.setAudioModeAsync({
          playsInSilentModeIOS: true,
          shouldDuckAndroid: false,
          playThroughEarpieceAndroid: false,
          staysActiveInBackground: true,
        });
        if (cancelled) return;
        const { sound } = await Audio.Sound.createAsync(
          require('./assets/alarm.wav'),
          { isLooping: true, volume: 1.0, shouldPlay: true }
        );
        if (cancelled) { sound.unloadAsync().catch(() => {}); return; }
        alarmSoundRef.current = sound;
      } catch (e) {}
    })();
    const silence = setTimeout(() => {
      Vibration.cancel();
      if (alarmSoundRef.current) alarmSoundRef.current.stopAsync().catch(() => {});
    }, 120000);
    return () => {
      cancelled = true;
      clearTimeout(silence);
      Vibration.cancel();
      if (alarmSoundRef.current) {
        alarmSoundRef.current.stopAsync().catch(() => {});
        alarmSoundRef.current.unloadAsync().catch(() => {});
        alarmSoundRef.current = null;
      }
    };
  }, [activeAlarm]);

  const closeAlarm = async () => {
    // Stop the bell right away on confirm, snooze, or close.
    Vibration.cancel();
    if (alarmSoundRef.current) {
      const sound = alarmSoundRef.current;
      alarmSoundRef.current = null;
      sound.stopAsync().catch(() => {});
      sound.unloadAsync().catch(() => {});
    }
    await AsyncStorage.removeItem(PENDING_ALARM_KEY).catch(() => {});
    if (activeAlarm && activeAlarm.id) {
      // Displayed only: a pending snooze may share this id.
      await notifee.cancelDisplayedNotification(activeAlarm.id).catch(() => {});
    }
    setShowSnoozeOptions(false);
    setActiveAlarm(null);
  };

  // تأكيد: close the alarm and mark the appointment confirmed.
  const confirmAlarm = async () => {
    const confirmedTitle = activeAlarm && !activeAlarm.test ? activeAlarm.title : '';
    if (activeAlarm && activeAlarm.appointmentId) {
      await updateDoc(doc(db, 'appointments', activeAlarm.appointmentId), {
        confirmed: true,
        confirmedAt: serverTimestamp(),
      }).catch(() => {});
    }
    await closeAlarm();
    // After confirming a visit/appointment, offer a client follow-up.
    if (confirmedTitle) openFollowUp(confirmedTitle);
  };

  // تأجيل: re-fire the full-screen alarm after the chosen minutes.
  const postponeAlarm = async (minutes) => {
    if (!activeAlarm) return;
    const when = Date.now() + minutes * 60000;
    const d = new Date(when);
    const alarm = activeAlarm;
    await closeAlarm();
    const ap = appointments.find((x) => x.id === alarm.appointmentId);
    await scheduleAlarmNotification({
      id: alarm.appointmentId ? `${PREFIX}${alarm.appointmentId}-snooze` : 'brainbox-test-alarm',
      title: `⏰ ${alarm.title}`,
      body: t.notifBody(formatTime12(d, language)),
      timestamp: when,
      data: {
        title: alarm.title, appointmentId: alarm.appointmentId || '',
        forTime: String(ap ? ap.triggerAt : ''), test: alarm.test ? '1' : '',
      },
    }).catch(() => setNotice(t.healthFailed));
  };

  // إلغاء: close without confirming.
  const cancelAlarm = async () => { await closeAlarm(); };

  const changeTheme = (dark) => {
    setIsDark(dark);
    AsyncStorage.setItem('brainbox-theme', dark ? 'dark' : 'light').catch(() => {});
  };
  const changeDialCountry = (code) => {
    // Dialing code for the contacts-sync phone field only.
    setDialCountryCode(code);
    setShowDialCodePicker(false);
    AsyncStorage.setItem('brainbox-dial-country', code).catch(() => {});
  };
  const changeDailySummary = (on) => {
    setDailySummary(on);
    AsyncStorage.setItem('brainbox-daily-summary', on ? '1' : '0').catch(() => {});
  };
  // Morning summary: reschedule whenever the data it summarizes changes.
  useEffect(() => {
    if (!user) return undefined;
    const run = () => alarmQueue.run(() => rescheduleDailySummary({
      enabled: dailySummary && notifsEnabled, appointments, lang: language,
    }));
    run();
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') run(); });
    return () => sub.remove();
  }, [user, dailySummary, notifsEnabled, appointments, language]);

  // ---- Contacts sync (on-device only, optional, never blocks entry) ----
  const loadContacts = async (request) => {
    try {
      let perm = await Contacts.getPermissionsAsync();
      if (!perm.granted && request) perm = await Contacts.requestPermissionsAsync();
      setContactsGranted(Boolean(perm.granted));
      if (!perm.granted) {
        if (request) setContactsNotice(t.contactsDenied);
        return;
      }
      const { data } = await Contacts.getContactsAsync({
        fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers],
      });
      const rows = (data || [])
        .map((c) => ({
          id: c.id,
          name: c.name || '',
          numbers: (c.phoneNumbers || []).map((p) => p.number || p.digits || '').filter(Boolean),
        }))
        .filter((c) => c.name && c.numbers.length);
      setContactsList(rows);
      setContactsNotice('');
    } catch (e) {}
  };


  // ---- Google Contacts sync (optional; never blocks entry) ----
  const cacheGoogleContacts = async (rows) => {
    setGoogleContactsList(rows);
    try { await AsyncStorage.setItem(GOOGLE_CONTACTS_CACHE_KEY, JSON.stringify(rows)); } catch (e) {}
  };
  // Access token for People API. interactive=true may show Google account
  // picker + consent for the contacts scope; false stays silent.
  const googleAccessToken = async (interactive, scopes) => {
    if (!GOOGLE_CONFIGURED) throw new Error('google-not-configured');
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: interactive });
    if (!GoogleSignin.hasPreviousSignIn()) {
      if (!interactive) throw new Error('no-google-signin');
      await GoogleSignin.signIn();
    } else if (!interactive) {
      try { await GoogleSignin.signInSilently(); } catch (e) {}
    }
    if (interactive) {
      const granted = await GoogleSignin.addScopes({ scopes });
      if (!granted) throw new Error('scope-cancelled');
    }
    const tokens = await GoogleSignin.getTokens();
    if (!tokens || !tokens.accessToken) throw new Error('no-access-token');
    return tokens.accessToken;
  };
  const peopleErrorNotice = (e) => {
    const msg = JSON.stringify((e && e.body) || '');
    if (e && e.status === 403 && /SERVICE_DISABLED|has not been used|disabled/i.test(msg)) {
      return t.googleContactsApiOff;
    }
    return t.googleContactsFailed;
  };
  const syncGoogleContacts = async (interactive) => {
    if (googleContactsBusy) return;
    setGoogleContactsBusy(true);
    if (interactive) setGoogleContactsNotice(t.googleContactsBusy);
    try {
      let token = await googleAccessToken(interactive, [GOOGLE_CONTACTS_SCOPE]);
      let rows;
      try {
        rows = await fetchGoogleContacts(token);
      } catch (e) {
        if (e && e.status === 401) {
          await GoogleSignin.clearCachedAccessToken(token).catch(() => {});
          token = await googleAccessToken(interactive, [GOOGLE_CONTACTS_SCOPE]);
          rows = await fetchGoogleContacts(token);
        } else throw e;
      }
      await cacheGoogleContacts(rows);
      setGoogleContactsOn(true);
      try { await AsyncStorage.setItem(GOOGLE_CONTACTS_ENABLED_KEY, '1'); } catch (e) {}
      setGoogleContactsNotice('');
    } catch (e) {
      if (interactive && e && e.code !== statusCodes.SIGN_IN_CANCELLED) {
        setGoogleContactsNotice(peopleErrorNotice(e));
      } else if (interactive) {
        setGoogleContactsNotice('');
      }
    } finally {
      setGoogleContactsBusy(false);
    }
  };
  // Restore contacts sync on launch only when the user's own phone
  // number is already saved (it is mandatory to enable sync). If the
  // number is only in the account profile, the effect below activates
  // sync silently once the profile loads.
  useEffect(() => {
    (async () => {
      try {
        const [cached, enabled, sync, storedPhone] = await Promise.all([
          AsyncStorage.getItem(GOOGLE_CONTACTS_CACHE_KEY),
          AsyncStorage.getItem(GOOGLE_CONTACTS_ENABLED_KEY),
          AsyncStorage.getItem('brainbox-contacts-sync'),
          AsyncStorage.getItem('brainbox-phone'),
        ]);
        const on = sync === '1' || (sync === null && enabled === '1');
        if (!on) return;
        contactsSyncWantedRef.current = true;
        if (!/^\+?[0-9]{7,15}$/.test(String(storedPhone || '').replace(/[\s\-()]/g, ''))) return;
        setContactsSync(true);
        loadContacts(false);
        if (cached) {
          const rows = JSON.parse(cached);
          if (Array.isArray(rows)) setGoogleContactsList(rows);
        }
        setGoogleContactsOn(true);
        syncGoogleContacts(false);
      } catch (e) {}
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!contactsSyncWantedRef.current || contactsSync) return;
    if (!/^\+?[0-9]{7,15}$/.test(String(phone || '').replace(/[\s\-()]/g, ''))) return;
    setContactsSync(true);
    loadContacts(false);
    syncGoogleContacts(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, contactsSync]);

  const deductVoiceCredit = () => {
    if (!isVip && user) {
      setDoc(doc(db, 'users', user.uid), { voiceCredits: increment(-1) }, { merge: true }).catch(() => {});
    }
  };
  const openContactAction = (contact, action, chargeVoice) => {
    const number = contact && contact.numbers && contact.numbers[0];
    if (!number) return;
    setContactPicker(null);
    if (chargeVoice) deductVoiceCredit();
    setNotice(action === 'whatsapp' ? t.openingWhatsapp(contact.name) : t.callingContact(contact.name));
    if (action === 'whatsapp') {
      Linking.openURL(`https://wa.me/${intlDigits(number)}`).catch(() => {});
    } else {
      Linking.openURL(`tel:${String(number).replace(/[^0-9+]/g, '')}`).catch(() => {});
    }
  };
  // One picker row per number, so a contact with two numbers is a choice.
  const expandContactNumbers = (matches) => matches.flatMap((c) => (
    (c.numbers || []).map((number) => ({ ...c, numbers: [number] }))
  ));
  const contactAction = (title, action) => {
    const matches = expandContactNumbers(matchContacts(title, allContacts));
    if (!matches.length) return;
    if (matches.length === 1) openContactAction(matches[0], action);
    else setContactPicker({ matches, action });
  };
  // Voice/text contact command (2.3.1): «اتصلي بمحمد سمير», «كلم محمد»,
  // «ابعت واتساب لمحمد» — search synced contacts (Arabic spoken name
  // matches English saved names and vice versa) and call/open WhatsApp
  // immediately; picker when several match, clear message when none do.
  const handleContactCommand = (command) => {
    setAiPreview(null);
    setTranscript('');
    if (!contactsSync || !allContacts.length) {
      setNotice(t.contactSyncOff);
      setActiveTab('settings');
      return;
    }
    const matches = expandContactNumbers(matchContacts(command.name, allContacts));
    if (!matches.length) {
      setNotice(t.contactNotFound(command.name));
      return;
    }
    if (matches.length === 1) openContactAction(matches[0], command.action, true);
    else setContactPicker({ matches, action: command.action, chargeVoice: true });
  };
  // Card action buttons on ONE row, all exactly the same size (flex: 1,
  // same height): follow-up (appointments) + call + WhatsApp when the
  // title names a contact.
  const contactButtons = (title) => {
    const hasContact = (contactsGranted || googleContactsOn) && allContacts.length
      && matchContacts(title, allContacts).length > 0;
    const chipStyle = (color) => ({
      flex: 1, height: 36, flexDirection: rowDir, alignItems: 'center',
      justifyContent: 'center', gap: 5, borderWidth: 1, borderColor: color,
      borderRadius: 14, paddingHorizontal: 6,
    });
    const chip = (action, icon, label, color) => (
      <TouchableOpacity key={action} onPress={() => contactAction(title, action)}
        style={chipStyle(color)}>
        <Ionicons name={icon} size={15} color={color} />
        <Text numberOfLines={1} style={{ color, fontWeight: '800', fontSize: 12.5 }}>{label}</Text>
      </TouchableOpacity>
    );
    return (
      <View style={{ flexDirection: rowDir, gap: 8, marginTop: 8 }}>
        <TouchableOpacity onPress={() => openFollowUp(title)} style={chipStyle(GOLD)}>
            <Ionicons name="repeat-outline" size={15} color={GOLD} />
            <Text numberOfLines={1} style={{ color: GOLD, fontWeight: '800', fontSize: 12.5 }}>{t.followUp}</Text>
        </TouchableOpacity>
        {hasContact && chip('call', 'call-outline', t.callBtn, GOLD)}
        {hasContact && chip('whatsapp', 'logo-whatsapp', t.whatsappBtn, '#25D366')}
        {!hasContact && (
          <>
            <View style={{ flex: 1 }} />
            <View style={{ flex: 1 }} />
          </>
        )}
      </View>
    );
  };


  // One simple toggle, no explanation UI. The user's own phone number
  // (field below the toggle) is mandatory: sync cannot turn on without
  // a valid number, which is saved to the account. Then device +
  // Google contacts load by themselves.
  const stopContactsSync = () => {
    contactsSyncWantedRef.current = false;
    setContactsSync(false);
    AsyncStorage.setItem('brainbox-contacts-sync', '0').catch(() => {});
    setContactsList([]);
    setGoogleContactsList([]);
    setGoogleContactsOn(false);
    AsyncStorage.multiRemove([GOOGLE_CONTACTS_ENABLED_KEY, GOOGLE_CONTACTS_CACHE_KEY]).catch(() => {});
  };
  const toggleContactsSync = async (next) => {
    if (!next) { stopContactsSync(); return; }
    const e164 = toE164(phoneInput);
    if (!e164) {
      setPhoneNotice(phoneInput.trim() ? t.phoneInvalid : t.phoneRequiredSync);
      return;
    }
    setPhoneNotice('');
    await saveSyncPhone(e164);
    contactsSyncWantedRef.current = true;
    setContactsSync(true);
    AsyncStorage.setItem('brainbox-contacts-sync', '1').catch(() => {});
    loadContacts(true);
    syncGoogleContacts(true);
  };
  const onSyncPhoneChange = (value) => {
    setPhoneInput(value);
    setPhoneNotice('');
    if (contactsSync && !toE164(value)) {
      stopContactsSync();
      setPhoneNotice(t.phoneRequiredSync);
    }
  };
  const onSyncPhoneBlur = () => {
    const e164 = toE164(phoneInput);
    if (e164 && e164 !== phone) saveSyncPhone(e164);
  };
  const contactsSyncSection = (bgColor, fgColor, mutedColor) => (
    <>
      <TouchableOpacity onPress={() => toggleContactsSync(!contactsSync)}
        style={[styles.card, styles.listCard, { backgroundColor: bgColor, flexDirection: rowDir }]}>
        <Ionicons name={contactsSync ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
        <Text style={{ color: fgColor, fontWeight: '700', fontSize: 15, flex: 1, textAlign: align, marginHorizontal: 10 }}>
          {t.contactsTitle}{contactsSync && allContacts.length ? ` • ${allContacts.length}` : ''}
        </Text>
      </TouchableOpacity>
      <View style={[styles.card, { backgroundColor: bgColor, padding: 14, marginBottom: 10 }]}>
        <Text style={[styles.fieldLabel, { color: fgColor, textAlign: align }]}>{t.phone}</Text>
        <View style={[styles.inputRow, { marginBottom: 0 }]}>
          <Ionicons name="call-outline" size={20} color={GOLD} />
          <TouchableOpacity onPress={() => setShowDialCodePicker(true)}>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 15, paddingHorizontal: 6 }}>
              +{DIAL_CODES[dialCountryCode] || '20'}
            </Text>
          </TouchableOpacity>
          <TextInput value={phoneInput} onChangeText={onSyncPhoneChange} onBlur={onSyncPhoneBlur}
            placeholder={t.phonePh} placeholderTextColor="#7A7264"
            keyboardType="phone-pad" autoComplete="tel"
            style={[styles.inputFlex, { color: fgColor, textAlign: align }]} />
        </View>
        {!!(phoneNotice || contactsNotice || googleContactsNotice) && (
          <Text style={{ color: '#EF4444', fontWeight: '700', fontSize: 13, textAlign: align, marginTop: 8 }}>
            {phoneNotice || contactsNotice || googleContactsNotice}
          </Text>
        )}
      </View>
    </>
  );

  // ---- Client follow-up ----
  const followUpTitleFor = (title) => {
    const clean = String(title || '').replace(/^[⏰\s]+/, '').trim();
    if (/^متابعة/.test(clean)) return clean;
    const name = clean.replace(/^(زيارة|موعد|معاد|اجتماع)\s+(مع\s+)?/, '').trim();
    return name ? `متابعة ${name}` : clean;
  };
  const openFollowUp = (title) => {
    setFollowUpChoice('tomorrow');
    setFollowUpDateInput('');
    setFollowUpTimeInput(formatTime12('09:00', language));
    setFollowUpWarning('');
    setFollowUpFor({ title: followUpTitleFor(title) });
  };
  // One planned item -> Notifee. Fixed ids make re-scheduling idempotent.
  const scheduleItem = (item) => {
    const { id, title } = item.appointment;
    const when = new Date(item.appointment.triggerAt);
    const label = formatTime12(when, language);
    const common = {
      id: item.id, title: `⏰ ${title}`, timestamp: item.at, data: { title, appointmentId: id },
    };
    return item.kind === 'at'
      ? scheduleAlarmNotification({ ...common, body: t.notifBody(label) })
      : scheduleReminderNotification({ ...common, body: t.reminderBefore(item.mins, label) });
  };

  // Self-healing: restores missing alarms and removes stale ones.
  const syncAlarms = () => {
    alarmQueue.run(async (isStopped) => {
      const existing = await notifee.getTriggerNotifications();
      const { cancel, schedule } = diffTriggers(appointments, existing, {
        enabled: notifsEnabled, mayCancelUnknown: serverConfirmed,
      });
      for (const id of cancel) await notifee.cancelTriggerNotification(id).catch(() => {});
      for (const item of schedule) {
        if (isStopped()) return;
        await scheduleItem(item).catch(() => {});
      }
    });
  };
  useEffect(() => {
    if (!user) return undefined;
    syncAlarms();
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') syncAlarms(); });
    return () => sub.remove();
  }, [user, appointments, serverConfirmed, notifsEnabled, language]);

  const cancelAppointmentAlarms = (id) => Promise.all(['30', '5', 'at', 'snooze']
    .map((k) => notifee.cancelNotification(`${PREFIX}${id}-${k}`).catch(() => {})));
  // Sign-out: remove every scheduled and shown notification of this account.
  const handleSignOut = async () => {
    await alarmQueue.stop(async () => {
      await notifee.cancelAllNotifications().catch(() => {});
      await AsyncStorage.removeItem(PENDING_ALARM_KEY).catch(() => {});
    });
    setActiveAlarm(null);
    setAiPreview(null);
    setEditing(null);
    try {
      await signOut(auth);
      setAppointments([]);
    } catch (e) {
      alarmQueue.resume();
      syncAlarms();
    }
  };

  const confirmDelete = (ap) => Alert.alert(t.deleteTitle, t.deleteMessage(ap.title), [
    { text: t.cancel, style: 'cancel' },
    { text: t.deleteConfirm, style: 'destructive', onPress: () => removeAppointment(ap.id) },
  ]);

  const removeAppointment = (id) => {
    cancelAppointmentAlarms(id);
    deleteDoc(doc(db, 'appointments', id)).catch(() => {});
  };

  // ---- Editing a saved appointment ----
  const openEdit = (ap) => setEditing({ ap, title: ap.title || '', when: new Date(ap.triggerAt) });
  const stepEdit = (unit, n) => setEditing((e) => {
    const d = new Date(e.when);
    if (unit === 'day') d.setDate(d.getDate() + n);
    else if (unit === 'hour') d.setHours((d.getHours() + n + 24) % 24);
    else if (unit === 'minute') d.setMinutes((d.getMinutes() + n + 60) % 60);
    return { ...e, when: d, error: '' };
  });
  const saveEdit = () => {
    const title = editing.title.trim();
    const when = new Date(editing.when);
    when.setSeconds(0, 0);
    const { ap } = editing;
    const moved = when.getTime() !== new Date(ap.triggerAt).setSeconds(0, 0);
    if (!title) { setEditing({ ...editing, error: t.writeTitle }); return; }
    if (moved && when.getTime() <= Date.now()) { setEditing({ ...editing, error: t.pastTime }); return; }
    const created = ap.createdAt && ap.createdAt.seconds ? ap.createdAt.seconds * 1000 : Date.now();
    const time24 = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
    if (!moved && title === ap.title) { setEditing(null); return; } // nothing changed
    // The sync effect reschedules once the local snapshot updates.
    cancelAppointmentAlarms(ap.id);
    updateDoc(doc(db, 'appointments', ap.id), {
      title, time24, time: time24, period: when.getHours() < 12 ? 'صباحًا' : 'مساءً',
      dayOffset: offsetFromCreation(created, when.getTime()), triggerAt: when.getTime(),
      ...(moved ? { confirmed: false, confirmedAt: serverTimestamp() } : {}),
    }).catch(() => setNotice(t.editFailed));
    setEditing(null);
  };

  const conflictText = (when, excludeId) => {
    const hits = findConflicts(appointments, when, excludeId);
    return hits.length
      ? t.conflict(hits.map((a) => `«${a.title}» ${formatTime12(new Date(a.triggerAt), language)}`).join('، '))
      : '';
  };

  // ---- Alarm health check and test ----
  const checkAlarmHealth = async () => {
    try {
      const st = await notifee.getNotificationSettings();
      const channel = await notifee.getChannel(ALARM_CHANNEL_ID);
      const battery = await notifee.isBatteryOptimizationEnabled();
      setAlarmHealth({
        notif: st.authorizationStatus >= AuthorizationStatus.AUTHORIZED && !(channel && channel.blocked),
        exact: !st.android || st.android.alarm !== AndroidNotificationSetting.DISABLED,
        battery: !battery,
      });
    } catch (e) { setNotice(t.healthFailed); }
  };
  const testAlarm = async () => {
    await checkAlarmHealth();
    await ensureAlarmChannel().catch(() => {});
    const at = Date.now() + 60000;
    try {
      await scheduleAlarmNotification({
        id: 'brainbox-test-alarm', title: `⏰ ${t.testTitle}`, body: t.testHint, timestamp: at,
        data: { title: t.testTitle, test: '1' },
      });
      setNotice(t.testHint);
    } catch (e) { setNotice(t.healthFailed); }
  };

  // Shared appointment creation (voice/manual save + follow-ups): same
  // Firestore fields as before, reminders 30/5 min before + full-screen
  // alarm at the time. No schema change, so rules stay as they are.
  const createAppointment = async (title, trigger) => {
    if (!user) return null;
    trigger.setSeconds(0, 0);
    const time24 = `${String(trigger.getHours()).padStart(2, '0')}:${String(trigger.getMinutes()).padStart(2, '0')}`;
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dayOffset = Math.max(0, Math.round((startOf(trigger) - startOf(new Date())) / 86400000));
    const apptRef = doc(collection(db, 'appointments'));
    setDoc(apptRef, {
      uid: user.uid, title, time24, time: time24,
      period: trigger.getHours() < 12 ? 'صباحًا' : 'مساءً',
      location: '', dayOffset, triggerAt: trigger.getTime(), createdAt: serverTimestamp()
    }).catch(() => {});
    if (!isOnlineRef.current) setNotice(t.offlineSaved);
    if (notifsEnabled) {
      const ap = { id: apptRef.id, title, triggerAt: trigger.getTime() };
      for (const item of diffTriggers([ap], [], {}).schedule) await scheduleItem(item).catch(() => {});
    }
    return apptRef.id;
  };
  const parseTimeInput = (value, fallbackHour) => {
    const tm = /^(\d{1,2}):([0-5]\d)\s*(صباحًا|صباحا|مساءً|مساء|AM|PM|am|pm)?$/.exec(String(value || '').trim());
    if (!tm) return { hour: fallbackHour, minute: 0 };
    let hh = parseInt(tm[1], 10);
    const marker = tm[3] || '';
    if (/مساء|PM|pm/.test(marker) && hh < 12) hh += 12;
    if (/صباح|AM|am/.test(marker) && hh === 12) hh = 0;
    return { hour: hh <= 23 ? hh : fallbackHour, minute: parseInt(tm[2], 10) };
  };
  const saveFollowUp = async () => {
    if (!followUpFor || !user) return;
    const { hour, minute } = parseTimeInput(followUpTimeInput, 9);
    const trigger = new Date();
    if (followUpChoice === 'custom') {
      const raw = followUpDateInput.trim();
      let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
      if (m) trigger.setFullYear(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
      else {
        m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(raw);
        if (!m) { setNotice(t.followUpBadDate); return; }
        const year = m[3] ? (m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10)) : trigger.getFullYear();
        trigger.setFullYear(year, parseInt(m[2], 10) - 1, parseInt(m[1], 10));
        if (trigger.getTime() < Date.now() - 86400000 && !m[3]) trigger.setFullYear(year + 1);
      }
    } else {
      trigger.setDate(trigger.getDate() + (followUpChoice === 'week' ? 7 : 1));
    }
    trigger.setHours(hour, minute, 0, 0);
    if (trigger.getTime() <= Date.now()) trigger.setDate(trigger.getDate() + 1);
    const warning = conflictText(trigger.getTime());
    if (warning && warning !== followUpWarning) { setFollowUpWarning(warning); return; }
    setFollowUpWarning('');
    await createAppointment(followUpFor.title, trigger);
    const whenLabel = `${trigger.getDate()}/${trigger.getMonth() + 1} • ${formatTime12(trigger, language)}`;
    setFollowUpFor(null);
    setNotice(t.followUpSaved(whenLabel));
    setActiveTab('appointments');
  };

  // The user's own phone number gates contacts sync (mandatory field in
  // Settings) and is saved to the account profile in E.164 form.
  const normalizePhone = (v) => String(v || '').replace(/[\s\-()]/g, '');
  // Local number -> E.164 using the chosen dialing code; '' when invalid
  // (7-15 digits total including the country code).
  const toE164 = (v) => {
    let n = normalizePhone(v);
    if (n.startsWith('00')) n = `+${n.slice(2)}`;
    if (n.startsWith('+')) return /^\+[0-9]{7,15}$/.test(n) ? n : '';
    n = n.replace(/^0+/, '');
    const dial = DIAL_CODES[dialCountryCode] || '20';
    const full = `+${dial}${n}`;
    return /^[0-9]{6,14}$/.test(n) && /^\+[0-9]{7,15}$/.test(full) ? full : '';
  };
  const saveSyncPhone = async (e164) => {
    setPhone(e164);
    setPhoneInput(e164);
    AsyncStorage.setItem('brainbox-phone', e164).catch(() => {});
    if (user) {
      await setDoc(doc(db, 'users', user.uid), { phone: e164 }, { merge: true }).catch(() => {});
    }
  };

  // Google Drive backup: one simple toggle. Turning it on links the
  // user's own Drive (consent once) and saves immediately; after that it
  // re-saves automatically whenever appointments change, updating
  // the same BrainBox-backup.json file. No explanation UI, no extra steps.
  const driveBackupPayload = () => ({
    app: 'BrainBox',
    appointments: [...appointments]
      .map((ap) => ({ ap, when: appointmentDate(ap) }))
      .sort((a, b) => a.when - b.when)
      .map(({ ap, when }) => ({
        title: ap.title,
        dateTime: when.toISOString(),
        time12: formatTime12(when, language),
        confirmed: Boolean(ap.confirmed),
      })),
  });
  const saveDriveBackup = async (interactive) => {
    if (driveBackupBusy || !isOnlineRef.current) return false;
    const payload = driveBackupPayload();
    const sig = JSON.stringify(payload);
    if (!interactive && sig === driveBackupSigRef.current) return true;
    setDriveBackupBusy(true);
    try {
      const token = await googleAccessToken(interactive, [GOOGLE_DRIVE_FILE_SCOPE]);
      const content = JSON.stringify({ ...payload, exportedAt: new Date().toISOString() }, null, 2);
      const fileId = await AsyncStorage.getItem('brainbox-drive-backup-file').catch(() => null);
      let res;
      if (fileId) {
        res = await fetch(
          `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,name`,
          { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: content }
        );
        if (res.status === 404) {
          await AsyncStorage.removeItem('brainbox-drive-backup-file').catch(() => {});
          res = null;
        }
      }
      if (!res) {
        const boundary = 'brainbox-backup-boundary';
        const body = [
          `--${boundary}`,
          'Content-Type: application/json; charset=UTF-8',
          '',
          JSON.stringify({ name: 'BrainBox-backup.json', mimeType: 'application/json' }),
          `--${boundary}`,
          'Content-Type: application/json; charset=UTF-8',
          '',
          content,
          `--${boundary}--`,
          '',
        ].join('\r\n');
        res = await fetch(
          'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name',
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
            body,
          }
        );
      }
      let resBody = null;
      try { resBody = await res.json(); } catch (e) {}
      if (!res.ok) {
        const err = new Error(`drive-api-${res.status}`);
        err.status = res.status;
        err.body = resBody;
        throw err;
      }
      if (resBody && resBody.id) {
        await AsyncStorage.setItem('brainbox-drive-backup-file', resBody.id).catch(() => {});
      }
      driveBackupSigRef.current = sig;
      await AsyncStorage.setItem('brainbox-drive-backup-sig', sig).catch(() => {});
      setDriveBackupNotice(t.driveBackupDone((resBody && resBody.name) || 'BrainBox-backup.json'));
      return true;
    } catch (e) {
      if (interactive) {
        const msg = JSON.stringify((e && e.body) || '');
        if (e && e.code === statusCodes.SIGN_IN_CANCELLED) setDriveBackupNotice('');
        else if (e && e.status === 403 && /SERVICE_DISABLED|has not been used|disabled/i.test(msg)) {
          setDriveBackupNotice(t.driveBackupApiOff);
        } else setDriveBackupNotice(t.driveBackupFailed);
      }
      return false;
    } finally {
      setDriveBackupBusy(false);
    }
  };
  const toggleDriveBackup = async (next) => {
    setDriveBackup(next);
    driveBackupRef.current = next;
    AsyncStorage.setItem('brainbox-drive-backup', next ? '1' : '0').catch(() => {});
    if (next) {
      const ok = await saveDriveBackup(true);
      if (!ok) {
        setDriveBackup(false);
        driveBackupRef.current = false;
        AsyncStorage.setItem('brainbox-drive-backup', '0').catch(() => {});
      }
    } else {
      setDriveBackupNotice('');
    }
  };
  // Restore the toggle on launch; when on, back up automatically (silent)
  // whenever the data changes.
  useEffect(() => {
    (async () => {
      try {
        const [on, sig] = await Promise.all([
          AsyncStorage.getItem('brainbox-drive-backup'),
          AsyncStorage.getItem('brainbox-drive-backup-sig'),
        ]);
        if (sig) driveBackupSigRef.current = sig;
        if (on === '1') { setDriveBackup(true); driveBackupRef.current = true; }
      } catch (e) {}
    })();
  }, []);
  useEffect(() => {
    if (!user || !driveBackup) return undefined;
    const timer = setTimeout(() => { saveDriveBackup(false); }, 4000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, driveBackup, appointments]);

  // Microphone permission status for the Settings row. Reading the
  // status never prompts; the permission itself is requested only when
  // the user first taps the microphone or the Settings microphone row.
  const refreshPermStatus = async () => {
    try {
      const mic = await ExpoSpeechRecognitionModule.getPermissionsAsync();
      setPermStatus({ mic: Boolean(mic && mic.granted) });
    } catch (e) {}
  };
  const requestMicPerm = async () => {
    try { await ExpoSpeechRecognitionModule.requestPermissionsAsync(); } catch (e) {}
    refreshPermStatus();
  };
  // Background operation and full-screen alarms are mandatory and
  // silent: declared in the manifest (USE_FULL_SCREEN_INTENT,
  // USE_EXACT_ALARM, FOREGROUND_SERVICE, showWhenLocked/turnScreenOn)
  // and enabled from code here, with no setup screen, no option, and
  // no mention anywhere in the UI. Scheduling falls back silently to
  // the best available alternative where Android requires consent.
  const activateReminderSystemSilently = async () => {
    try { await ensureAlarmChannel(); } catch (e) {}
    try { await ensureReminderChannel(); } catch (e) {}
  };

  // Welcome splash: logo + slogan + gold loading bar, ~2.2s on every launch.
  useEffect(() => {
    Animated.timing(welcomeBar, { toValue: 1, duration: 2000, useNativeDriver: false }).start();
    const timer = setTimeout(() => setShowWelcome(false), 2200);
    return () => clearTimeout(timer);
  }, [welcomeBar]);

  // Silent mandatory reminder activation on launch; microphone status
  // stays fresh when returning from system settings (read-only check).
  useEffect(() => {
    activateReminderSystemSilently().catch(() => {});
    refreshPermStatus();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshPermStatus();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Drawer slide-in from the language's side (right in Arabic, left in English).
  useEffect(() => {
    if (showDrawer) {
      drawerAnim.setValue(0);
      Animated.timing(drawerAnim, { toValue: 1, duration: 240, useNativeDriver: true }).start();
    }
  }, [showDrawer, drawerAnim]);

  useEffect(() => {
    if (!user) return;
    const owner = user.email?.toLowerCase() === ADMIN_EMAIL;
    const uRef = doc(db, 'users', user.uid);
    // Offline-first: paint last known data from the local cache immediately,
    // then let Firestore listeners refresh/sync when connectivity allows.
    let cancelled = false;
    (async () => {
      const [cAppts, cProfile] = await Promise.all([
        cacheLoad(user.uid, 'appointments'), cacheLoad(user.uid, 'profile'),
      ]);
      if (cancelled) return;
      if (Array.isArray(cAppts)) setAppointments((prev) => (prev.length ? prev : cAppts));
      if (cProfile) {
        if (typeof cProfile.voiceCredits === 'number') setCredits(cProfile.voiceCredits);
        if (typeof cProfile.notificationsEnabled === 'boolean') setNotifsEnabled(cProfile.notificationsEnabled);
        if (typeof cProfile.phone === 'string' && cProfile.phone) { setPhone(cProfile.phone); setPhoneInput(cProfile.phone); }
        if (typeof cProfile.displayName === 'string' && cProfile.displayName) setProfileName(cProfile.displayName);
        setIsAdmin(owner || cProfile.role === 'admin');
        setVipUntil(cProfile.vipUntil || null);
        setIsVip(owner || Boolean(cProfile.isUnlimitedVip) || (cProfile.vipUntil && cProfile.vipUntil > Date.now()));
      }
    })();
    const onListenError = () => {}; // offline: keep showing cached data
    const unsubUser = onSnapshot(uRef, (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        const adm = owner || d.role === 'admin';
        setIsAdmin(adm);
        const until = d.vipUntil && typeof d.vipUntil.toMillis === 'function'
          ? d.vipUntil.toMillis()
          : (typeof d.vipUntil === 'number' ? d.vipUntil : null);
        setVipUntil(until);
        setIsVip(adm || Boolean(d.isUnlimitedVip) || (until !== null && until > Date.now()));
        if (typeof d.voiceCredits === 'number') setCredits(d.voiceCredits);
        if (typeof d.notificationsEnabled === 'boolean') setNotifsEnabled(d.notificationsEnabled);
        if (d.pendingGift > 0) setGiftAmount(d.pendingGift);
        if (typeof d.phone === 'string') {
          setPhone(d.phone);
          if (d.phone) setPhoneInput(d.phone);
        }
        if (typeof d.displayName === 'string') setProfileName(d.displayName);
        cacheSave(user.uid, 'profile', {
          role: d.role || 'user', isUnlimitedVip: Boolean(d.isUnlimitedVip),
          voiceCredits: d.voiceCredits, notificationsEnabled: d.notificationsEnabled,
          vipUntil: until, phone: d.phone || '', displayName: d.displayName || '',
        });
      } else {
        setIsAdmin(owner);
        setIsVip(owner);
        const displayName = user.displayName || user.email?.split('@')[0] || 'User';
        setProfileName(displayName);
        setDoc(uRef, {
          email: user.email || '',
          displayName,
          role: owner ? 'admin' : 'user',
          isUnlimitedVip: owner,
          voiceCredits: FREE_TRIAL_CREDITS,
          notificationsEnabled: true,
          pendingGift: 0,
          phone: '',
          createdAt: serverTimestamp()
        }, { merge: true }).catch(() => {});
      }
    }, onListenError);
    let unsubAll = () => {};
    if (owner) {
      unsubAll = onSnapshot(collection(db, 'users'), (s) => {
        setAllUsers(s.docs.map(d => ({ uid: d.id, ...d.data() })));
      }, onListenError);
    }
    const unsubA = onSnapshot(query(collection(db, 'appointments'), where('uid', '==', user.uid)), { includeMetadataChanges: true }, (s) => {
      const rows = s.docs.map(plainDoc);
      if (!s.metadata.fromCache) setServerConfirmed(true);
      setAppointments(rows);
      cacheSave(user.uid, 'appointments', rows);
    }, onListenError);
    return () => { cancelled = true; setServerConfirmed(false); unsubUser(); unsubAll(); unsubA(); };
  }, [user]);

  const arabicAuthError = (e) => {
    const code = e && e.code ? e.code : '';
    if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) return t.errWrong;
    if (code.includes('email-already-in-use')) return t.errInUse;
    if (code.includes('weak-password')) return t.errWeak;
    if (code.includes('invalid-email')) return t.errInvalidEmail;
    if (code.includes('network')) return t.errNetwork;
    if (code.includes('too-many-requests')) return t.errTooMany;
    if (code.includes('account-exists-with-different-credential')) return t.errDiffCred;
    return t.errGeneric;
  };

  const handleAuth = async () => {
    setAuthError('');
    if (!isOnlineRef.current) { setAuthError(t.offlineNeedNet); return; }
    try {
      if (isSignUp) await createUserWithEmailAndPassword(auth, email.trim(), password);
      else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (e) { setAuthError(arabicAuthError(e)); }
  };

  const handleGoogle = async () => {
    setAuthError('');
    if (!isOnlineRef.current) { setAuthError(t.offlineNeedNet); return; }
    if (!GOOGLE_CONFIGURED) {
      setAuthError(t.googleNotSetup);
      return;
    }
    try {
      await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      const result = await GoogleSignin.signIn();
      const idToken = result?.idToken || result?.data?.idToken;
      if (!idToken) throw new Error('missing-id-token');
      const credential = GoogleAuthProvider.credential(idToken);
      await signInWithCredential(auth, credential);
    } catch (e) {
      if (e?.code === statusCodes.SIGN_IN_CANCELLED) return;
      if (e?.code === statusCodes.IN_PROGRESS) return;
      if (e?.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        setAuthError(t.playServices);
        return;
      }
      setAuthError(e?.code && String(e.code).startsWith('auth/') ? arabicAuthError(e) : t.googleFailed);
    }
  };

  const handleForgotPassword = async () => {
    setAuthError('');
    if (!isOnlineRef.current) { setAuthError(t.offlineNeedNet); return; }
    if (!email.trim()) { setAuthError(t.enterEmailFirst); return; }
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setAuthError(t.resetSent);
    } catch (e) { setAuthError(arabicAuthError(e)); }
  };

  // Rewarded video: +10 voice credits, granted only after the ad reward
  // event fires (full watch). Firestore rules allow self +10 / -1 only.
  const watchRewardedAd = () => {
    if (adBusy || !user) return;
    if (!isOnlineRef.current) { setPlanNotice(t.offlineNeedNet); return; }
    setAdBusy(true);
    setPlanNotice(t.adLoading);
    let rewarded = false;
    const ad = RewardedAd.createForAdRequest(REWARDED_AD_UNIT_ID, {
      requestNonPersonalizedAdsOnly: true,
    });
    const cleanup = () => { unsubLoaded(); unsubEarned(); unsubClosed(); unsubError(); };
    const unsubLoaded = ad.addAdEventListener(RewardedAdEventType.LOADED, () => { try { ad.show(); } catch (e) {} });
    const unsubEarned = ad.addAdEventListener(RewardedAdEventType.EARNED_REWARD, async () => {
      rewarded = true;
      try {
        await setDoc(doc(db, 'users', user.uid), { voiceCredits: increment(REWARDED_CREDITS) }, { merge: true }).catch(() => {});
        setPlanNotice(t.adRewarded);
        setNotice('');
      } catch (e) { setPlanNotice(t.errGeneric); }
    });
    const unsubClosed = ad.addAdEventListener(AdEventType.CLOSED, () => {
      cleanup();
      setAdBusy(false);
      setShowOutOfVoice(false);
      if (!rewarded) setPlanNotice(t.adNoReward);
    });
    const unsubError = ad.addAdEventListener(AdEventType.ERROR, () => {
      cleanup();
      setAdBusy(false);
      setPlanNotice(t.adNotReady);
    });
    try { ad.load(); } catch (e) { cleanup(); setAdBusy(false); setPlanNotice(t.adNotReady); }
  };

  // Unlimited subscription (100 EGP / 6 months): UI and vipUntil logic are
  // ready, but payment is not connected yet, so never claim success here.
  // When payment goes live, vipUntil must be set server-side / by admin —
  // Firestore rules do not let users grant themselves a subscription.
  const handleSubscribe = () => { setPlanNotice(t.paymentSoon); };

  const toggleVoice = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isRecording) { ExpoSpeechRecognitionModule.stop(); setIsRecording(false); return; }
    if (!isVip && credits <= 0) { setNotice(t.noVoice); setShowOutOfVoice(true); return; }
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) return;
    setTranscript('');
    setIsRecording(true);
    ExpoSpeechRecognitionModule.start({ lang: isRTL ? 'ar-EG' : 'en-US', interimResults: true });
  };

  const analyzeCommand = (text) => {
    setNotice('');
    if (!isVip && credits <= 0) {
      setAiPreview(null);
      setNotice(t.noVoice);
      setShowOutOfVoice(true);
      return;
    }
    const parsed = parseCommand(text);
    if (parsed && parsed.kind === 'contact') {
      handleContactCommand(parsed);
      return;
    }
    // Show the editable time in 12-hour form; savePreviewItem parses it back.
    if (parsed && parsed.time24) {
      parsed.time24 = formatTime12(parsed.time24, language);
    }
    setAiPreview(parsed);
  };

  const previewTrigger = () => {
    const d = aiPreview.triggerDate ? new Date(aiPreview.triggerDate) : new Date(Date.now() + 3600000);
    if ((aiPreview.time24 || '').trim()) {
      const { hour, minute } = parseTimeInput(aiPreview.time24, d.getHours());
      d.setHours(hour, minute, 0, 0);
    }
    return d;
  };
  const previewConflict = aiPreview && !aiPreview.needsPeriod ? conflictText(previewTrigger().getTime()) : '';

  const savePreviewItem = async () => {
    if (!aiPreview || !user) return;
    const title = (aiPreview.title || '').trim();
    if (!title) { setNotice(t.writeTitle); return; }
    if (aiPreview.needsPeriod) { setNotice(t.choosePeriod); return; }
    if (!isVip && credits <= 0) { setNotice(t.noVoiceShort); return; }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!isVip) setDoc(doc(db, 'users', user.uid), { voiceCredits: increment(-1) }, { merge: true }).catch(() => {});
    // Accepts 24-hour (17:30) and 12-hour (5:30 مساءً / 5:30 PM) input.
    const trigger = previewTrigger();
    // Fire exactly at the start of the displayed minute — never early.
    await createAppointment(title, trigger);
    setActiveTab('appointments');
    setAiPreview(null);
    setTranscript('');
  };

  const bg = isDark ? '#050505' : '#FAF7F0';
  const winW = Dimensions.get('window').width;
  const micSize = Math.round(winW * 0.40);
  const card = isDark ? '#14110A' : '#FFFFFF';
  const fg = isDark ? '#FFFFFF' : '#1A160E';
  const muted = isDark ? '#B8AE9C' : '#6B6252';


  const alarmDate = activeAlarm ? new Date(activeAlarm.time) : null;
  const alarmTimeLabel = alarmDate ? formatTime12(alarmDate, language) : '';

  // Full-screen alarm UI shown when a reminder fires.
  // Approved alarm design: logo free above a compact card sized to the
  // appointment only, three round buttons (confirm gold large, snooze,
  // cancel), on the shared app background. Fires full-screen over the
  // lock screen (fullScreenAction + showWhenLocked/turnScreenOn).
  const [alarmClock, alarmPeriod] = alarmTimeLabel.split(' ');
  const alarmModal = (
    // Back button is ignored on purpose, so an alarm is not dismissed by accident.
    <Modal visible={!!activeAlarm} animationType="fade" onRequestClose={() => {}}>
      <AppBackground dark style={{ direction: dir }}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={[styles.alarmWrap, { flex: 0, flexGrow: 1 }]}>
          <View style={styles.alarmLogoRing}>
            <Image source={require('./assets/logo.png')} style={{ width: 96, height: 96 }} resizeMode="contain" />
          </View>
          <View style={[styles.alarmCard, styles.alarmCardGlow]}>
            <View style={{ flexDirection: rowDir, alignItems: 'flex-end' }}>
              <Text style={styles.alarmTime}>{alarmClock}</Text>
              <Text style={styles.alarmPeriod}>{alarmPeriod}</Text>
            </View>
            <Text style={styles.alarmTitle}>{activeAlarm ? activeAlarm.title : ''}</Text>
            <Text style={[styles.alarmNow, { color: '#E5DCC8' }]}>{t.alarmNow}</Text>
            <View style={styles.alarmDivider}>
              <View style={styles.alarmLine} />
              <Ionicons name="time-outline" size={22} color={GOLD} />
              <View style={styles.alarmLine} />
            </View>
          </View>
          {showSnoozeOptions ? (
            <View style={[styles.alarmSnoozeRow, { flexDirection: rowDir }]}>
              {[5, 10, 15, 30].map((n) => (
                <TouchableOpacity key={n} onPress={() => postponeAlarm(n)} style={styles.alarmSnoozeChip}>
                  <Text style={styles.alarmSnoozeText}>{t.snoozeMinutes(n)}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : (
            <View style={[styles.alarmRoundRow, { flexDirection: rowDir }]}>
              <View style={styles.alarmRoundItem}>
                <TouchableOpacity onPress={() => setShowSnoozeOptions(true)} style={styles.alarmRoundBtn} accessibilityLabel={t.postponeAlarm}>
                  <MaterialCommunityIcons name="alarm-snooze" size={32} color={GOLD} />
                </TouchableOpacity>
                <Text style={[styles.alarmRoundLabel, { color: '#fff' }]}>{t.postponeAlarm}</Text>
              </View>
              <View style={styles.alarmRoundItem}>
                <TouchableOpacity onPress={confirmAlarm} style={styles.alarmConfirmBtn} accessibilityLabel={t.confirmAlarm}>
                  <Ionicons name="checkmark" size={42} color="#000" />
                </TouchableOpacity>
                <Text style={[styles.alarmRoundLabel, { color: GOLD }]}>{t.confirmAlarm}</Text>
              </View>
              <View style={styles.alarmRoundItem}>
                <TouchableOpacity onLongPress={cancelAlarm} delayLongPress={900}
                  style={[styles.alarmRoundBtn, styles.alarmRoundCancel]} accessibilityLabel={t.cancelAlarm}>
                  <Ionicons name="close" size={30} color="#EF4444" />
                </TouchableOpacity>
                <Text style={[styles.alarmRoundLabel, { color: '#fff' }]}>{t.cancelAlarm}</Text>
                <Text style={styles.alarmHoldHint}>{t.holdToCancel}</Text>
              </View>
            </View>
          )}
        </ScrollView>
      </AppBackground>
    </Modal>
  );

  const stepper = (label, value, unit, n) => (
    <View style={styles.stepRow}>
      <TouchableOpacity onPress={() => stepEdit(unit, -n)} style={styles.editStepBtn} accessibilityLabel={`- ${label}`}>
        <Ionicons name="remove" size={22} color="#000" />
      </TouchableOpacity>
      <Text style={{ color: fg, fontWeight: '800', fontSize: 16, flex: 1, textAlign: 'center' }}>{`${label}: ${value}`}</Text>
      <TouchableOpacity onPress={() => stepEdit(unit, n)} style={styles.editStepBtn} accessibilityLabel={`+ ${label}`}>
        <Ionicons name="add" size={22} color="#000" />
      </TouchableOpacity>
    </View>
  );
  const editModal = (
    <Modal visible={!!editing} transparent animationType="slide" onRequestClose={() => setEditing(null)}>
      <View style={styles.modalBackdrop}>
        {editing && (
          <ScrollView style={{ width: '100%', flexGrow: 0 }} keyboardShouldPersistTaps="handled"
            contentContainerStyle={[styles.card, { backgroundColor: card, padding: 18 }]}>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 18, textAlign: align }}>{t.editTitle}</Text>
            <TextInput value={editing.title} onChangeText={(v) => setEditing({ ...editing, title: v, error: '' })}
              style={[styles.input, { color: fg, textAlign: align }]} />
            {stepper(t.dayWord, `${editing.when.getDate()}/${editing.when.getMonth() + 1}/${editing.when.getFullYear()}`, 'day', 1)}
            {stepper(t.hourWord, formatTime12(editing.when, language), 'hour', 1)}
            {stepper(t.minuteWord, String(editing.when.getMinutes()).padStart(2, '0'), 'minute', 5)}
            <Text style={{ color: muted, textAlign: 'center' }}>{t.hourHint}</Text>
            {!!conflictText(editing.when.getTime(), editing.ap.id) && (
              <Text style={styles.conflictText}>{conflictText(editing.when.getTime(), editing.ap.id)}</Text>
            )}
            {!!editing.error && <Text style={[styles.conflictText, { color: '#EF4444' }]}>{editing.error}</Text>}
            <TouchableOpacity onPress={saveEdit} style={[styles.goldBtn, { marginTop: 12 }]}>
              <Text style={styles.goldBtnText}>{t.saveEdit}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setEditing(null)} style={{ padding: 12, alignItems: 'center' }}>
              <Text style={{ color: muted, fontWeight: '800' }}>{t.cancel}</Text>
            </TouchableOpacity>
          </ScrollView>
        )}
      </View>
    </Modal>
  );

  // Dialing-code picker for the contacts-sync phone field.
  const dialCodePickerModal = (
    <Modal visible={showDialCodePicker} transparent animationType="slide" onRequestClose={() => setShowDialCodePicker(false)}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.card, { backgroundColor: card, width: '100%', maxHeight: '85%', padding: 18 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 }}>
            <TouchableOpacity onPress={() => setShowDialCodePicker(false)}><Ionicons name="close" size={24} color={fg} /></TouchableOpacity>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 17 }}>{t.dialCode}</Text>
          </View>
          <ScrollView>
            {DIAL_COUNTRIES.map((c) => (
              <TouchableOpacity key={c.code} onPress={() => changeDialCountry(c.code)}
                style={[styles.card, styles.listCard, { backgroundColor: bg, flexDirection: rowDir }]}>
                <Ionicons name={dialCountryCode === c.code ? 'radio-button-on' : 'radio-button-off'} size={22} color={GOLD} />
                <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: align, marginHorizontal: 10 }}>
                  {isRTL ? `${c.nameAr} +${DIAL_CODES[c.code] || ''}` : `${c.nameEn} +${DIAL_CODES[c.code] || ''}`}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );


  const followUpModal = (
    <Modal visible={!!followUpFor} transparent animationType="slide" onRequestClose={() => setFollowUpFor(null)}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.card, { backgroundColor: card, width: '100%', padding: 18 }]}>
          <Text style={{ color: GOLD, fontWeight: '900', fontSize: 18, textAlign: align }}>{t.followUpTitle}</Text>
          <Text style={{ color: fg, fontWeight: '700', fontSize: 15, textAlign: align, marginTop: 6 }}>
            {followUpFor ? t.followUpFor(followUpFor.title.replace(/^متابعة\s+/, '')) : ''}
          </Text>
          <View style={[styles.optionRow, { flexDirection: rowDir, marginTop: 14 }]}>
            {[
              { id: 'tomorrow', label: t.followUpTomorrow },
              { id: 'week', label: t.followUpWeek },
              { id: 'custom', label: t.followUpCustom },
            ].map((o) => (
              <TouchableOpacity key={o.id} onPress={() => setFollowUpChoice(o.id)}
                style={[styles.optionChip, { backgroundColor: bg }, followUpChoice === o.id && styles.optionChipActive]}>
                <Text style={{ color: followUpChoice === o.id ? '#000' : fg, fontWeight: '800' }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {followUpChoice === 'custom' && (
            <TextInput value={followUpDateInput} onChangeText={setFollowUpDateInput}
              placeholder={t.followUpDatePh} placeholderTextColor="#7A7264"
              style={[styles.input, { color: fg, textAlign: align, marginTop: 12 }]} />
          )}
          {!!followUpWarning && <Text style={styles.conflictText}>{followUpWarning}</Text>}
          <TextInput value={followUpTimeInput} onChangeText={setFollowUpTimeInput}
            placeholder={t.followUpTimePh} placeholderTextColor="#7A7264"
            style={[styles.input, { color: fg, textAlign: align, marginTop: 12 }]} />
          <TouchableOpacity onPress={saveFollowUp} style={[styles.goldBtn, { width: '100%', marginTop: 6 }]}>
            <Text style={styles.goldBtnText}>{followUpWarning ? t.saveAnyway : t.followUpSave}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setFollowUpFor(null)} style={{ alignItems: 'center', marginTop: 12 }}>
            <Text style={{ color: muted, fontWeight: '800' }}>{t.followUpSkip}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );

  const contactPickerModal = (
    <Modal visible={!!contactPicker} transparent animationType="slide" onRequestClose={() => setContactPicker(null)}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.card, { backgroundColor: card, width: '100%', maxHeight: '80%', padding: 18 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 }}>
            <TouchableOpacity onPress={() => setContactPicker(null)}><Ionicons name="close" size={24} color={fg} /></TouchableOpacity>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 17 }}>{t.chooseContact}</Text>
          </View>
          <ScrollView>
            {(contactPicker ? contactPicker.matches : []).map((c) => (
              <TouchableOpacity key={`${c.id || c.name}-${c.numbers[0]}`} onPress={() => openContactAction(c, contactPicker.action, contactPicker.chargeVoice)}
                style={[styles.card, styles.listCard, { backgroundColor: bg, flexDirection: rowDir }]}>
                <Ionicons name={contactPicker && contactPicker.action === 'whatsapp' ? 'logo-whatsapp' : 'call-outline'}
                  size={22} color={contactPicker && contactPicker.action === 'whatsapp' ? '#25D366' : GOLD} />
                <View style={{ flex: 1, marginHorizontal: 10 }}>
                  <Text style={{ color: fg, fontWeight: '800', fontSize: 15, textAlign: align }}>{c.name}</Text>
                  <Text style={{ color: muted, fontWeight: '600', fontSize: 13, textAlign: align, marginTop: 2 }}>{c.numbers[0]}</Text>
                </View>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );

  const termsBody = (
    <View>
      {t.termsSections.map(([head, body]) => (
        <View key={head} style={{ marginBottom: 16 }}>
          <Text style={{ color: GOLD, fontWeight: '900', fontSize: 16, textAlign: align, marginBottom: 5 }}>{head}</Text>
          <Text style={{ color: '#EDE6D6', fontSize: 14.5, lineHeight: 24, textAlign: align }}>{body}</Text>
        </View>
      ))}
    </View>
  );

  // Welcome splash on every launch (approved design): simplified symmetric
  // golden brain, BrainBox, «يومك.. تحت السيطرة», gold loading bar.
  const welcomeScreen = (
    <AppBackground dark style={styles.welcomeWrap}>
      <StatusBar barStyle="light-content" />
      <Image source={require('./assets/logo.png')} style={styles.welcomeLogo} resizeMode="contain" />
      <Text style={styles.welcomeName}>
        <Text style={{ color: '#FFFFFF' }}>Brain</Text>
        <Text style={{ color: GOLD }}>Box</Text>
      </Text>
      <Text style={styles.welcomeSlogan}>{t.daySlogan}</Text>
      <Text style={styles.welcomeSub}>{t.slogan}</Text>
      <View style={styles.welcomeBarTrack}>
        <Animated.View style={[styles.welcomeBarFill, {
          width: welcomeBar.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
        }]} />
      </View>
      {alarmModal}
    </AppBackground>
  );

  if (showWelcome || !authReady) {
    return welcomeScreen;
  }

  if (!user) {
    return (
      <AppBackground dark>
      <SafeAreaView style={[styles.container, { direction: dir }]}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.loginWrap} keyboardShouldPersistTaps="handled">
          <Image source={require('./assets/logo.png')} style={styles.loginLogo} resizeMode="contain" />
          <Text style={styles.loginName}>
            <Text style={{ color: '#FFFFFF' }}>Brain</Text>
            <Text style={{ color: GOLD }}>Box</Text>
          </Text>
          <Text style={styles.loginSlogan}>{t.slogan}</Text>
          <Text style={styles.loginSub}>{t.loginSub}</Text>

          {/* No card/box: the form sits directly on the app background. */}
          <View style={styles.loginForm}>
            <Text style={[styles.fieldLabel, { textAlign: align }]}>{t.email}</Text>
            <View style={styles.inputRow}>
              <Ionicons name="mail-outline" size={20} color={GOLD} />
              <TextInput value={email} onChangeText={setEmail} placeholder="example@email.com"
                placeholderTextColor="#7A7264" autoCapitalize="none" keyboardType="email-address"
                style={[styles.inputFlex, { textAlign: align }]} />
            </View>
            <Text style={[styles.fieldLabel, { textAlign: align }]}>{t.password}</Text>
            <View style={styles.inputRow}>
              <Ionicons name="lock-closed-outline" size={20} color={GOLD} />
              <TextInput value={password} onChangeText={setPassword} placeholder="••••••••"
                placeholderTextColor="#7A7264" secureTextEntry={!showPassword} style={[styles.inputFlex, { textAlign: align }]} />
              <TouchableOpacity onPress={() => setShowPassword(!showPassword)}>
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color={GOLD} />
              </TouchableOpacity>
            </View>
            {authError ? <Text style={[styles.authError, { textAlign: align }]}>{authError}</Text> : null}
            <TouchableOpacity onPress={handleAuth} style={styles.goldBtn}>
              <Text style={styles.goldBtnText}>{isSignUp ? t.signUp : t.signIn}</Text>
            </TouchableOpacity>
            <View style={styles.orRow}>
              <View style={styles.orLine} /><Text style={styles.orText}>{t.or}</Text><View style={styles.orLine} />
            </View>
            <TouchableOpacity onPress={handleGoogle} style={styles.googleBtn}>
              <Text style={styles.googleG}>G</Text>
              <Text style={styles.googleText}>{t.google}</Text>
            </TouchableOpacity>
            {!isSignUp && (
              <TouchableOpacity onPress={handleForgotPassword} style={styles.linkBtn}>
                <Text style={{ color: muted, fontWeight: '700', fontSize: 14 }}>{t.forgot}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={() => setIsSignUp(!isSignUp)} style={styles.linkBtn}>
              <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 14 }}>
                {isSignUp ? t.haveAccount : t.newUser}
                <Text style={{ color: GOLD }}>{isSignUp ? t.doSignIn : t.doSignUp}</Text>
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
        {alarmModal}
      </SafeAreaView>
      </AppBackground>
    );
  }

  const todayAppointments = appointments.filter(a => (a.dayOffset || 0) === 0).length;
  const confirmedAppointments = appointments.filter(a => a.confirmed).length;
  const completionRate = appointments.length
    ? Math.round((confirmedAppointments / appointments.length) * 100) : 0;
  // Weekly statistics: current week Saturday..Friday.
  const weekStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 1) % 7)); return d; })();
  const weekEnd = new Date(weekStart.getTime() + 7 * 86400000);
  const inWeek = (date) => date >= weekStart && date < weekEnd;
  const tsDate = (ts) => (ts && typeof ts.seconds === 'number' ? new Date(ts.seconds * 1000) : null);
  const weeklyConfirmed = appointments.filter((ap) => ap.confirmed
    && inWeek(tsDate(ap.confirmedAt) || appointmentDate(ap))).length;
  const weeklyFollowUps = appointments.filter((ap) => /متابعة|follow-?up/i.test(String(ap.title || ''))
    && inWeek(appointmentDate(ap))).length;
  const weeklyTotal = appointments.filter((ap) => inWeek(appointmentDate(ap))).length;
  const weeklyUpcoming = appointments.filter((ap) => {
    const when = appointmentDate(ap);
    return when >= new Date() && when < new Date(Date.now() + 7 * 86400000);
  }).length;
  const weeklyPerDay = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(weekStart.getTime() + i * 86400000);
    return appointments.filter((ap) => {
      const when = appointmentDate(ap);
      return when.getFullYear() === day.getFullYear() && when.getMonth() === day.getMonth() && when.getDate() === day.getDate();
    }).length;
  });
  const weeklyMax = Math.max(1, ...weeklyPerDay);
  const displayName = profileName || user.displayName || (user.email ? user.email.split('@')[0] : '');

  const drawerItems = [
    { id: 'appointments', label: t.appointments, icon: 'calendar-outline' },
    { id: 'account', label: t.account, icon: 'card-outline' },
    { id: 'settings', label: t.settings, icon: 'settings-outline' },
  ];

  return (
    <AppBackground dark={isDark}>
    <SafeAreaView style={[styles.container, { direction: dir }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      <View style={[styles.header, { direction: 'ltr' }]}>
        {isRTL ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 38 }}>
            {isAdmin && (
              <TouchableOpacity onPress={() => setShowAdminModal(true)} style={styles.adminBadge}>
                <MaterialCommunityIcons name="crown" size={13} color="#000" /><Text style={{ color: '#000', fontWeight: '900', fontSize: 12 }}>Admin</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <TouchableOpacity onPress={() => setShowDrawer(true)} style={styles.iconBtn}>
            <Ionicons name="menu" size={26} color={GOLD} />
          </TouchableOpacity>
        )}
        <View style={{flexDirection:'row',alignItems:'center',gap:8}}><Image source={require('./assets/logo.png')} style={{width:40,height:40}} resizeMode="contain" /><Text style={{fontSize:23,fontWeight:'900'}}><Text style={{color: isDark ? '#FFFFFF' : '#1A160E'}}>Brain</Text><Text style={{color:GOLD}}>Box</Text></Text></View>
        {isRTL ? (
          <TouchableOpacity onPress={() => setShowDrawer(true)} style={styles.iconBtn}>
            <Ionicons name="menu" size={26} color={GOLD} />
          </TouchableOpacity>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 38, justifyContent: 'flex-end' }}>
            {isAdmin && (
              <TouchableOpacity onPress={() => setShowAdminModal(true)} style={styles.adminBadge}>
                <MaterialCommunityIcons name="crown" size={13} color="#000" /><Text style={{ color: '#000', fontWeight: '900', fontSize: 12 }}>Admin</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      </View>

      {/* Side menu */}
      <Modal visible={showDrawer} transparent animationType="fade" onRequestClose={() => setShowDrawer(false)}>
        <View style={[styles.drawerBackdrop, { direction: 'ltr', flexDirection: isRTL ? 'row' : 'row-reverse' }]}>
          <TouchableOpacity style={{ flex: 1 }} onPress={() => setShowDrawer(false)} />
          <Animated.View style={[styles.drawer, { direction: dir,
            borderLeftWidth: isRTL ? 1 : 0,
            borderRightWidth: isRTL ? 0 : 1,
            transform: [{
              translateX: drawerAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [isRTL ? 340 : -340, 0],
              }),
            }],
          }]}>
            <Image source={isDark ? require('./assets/bg-dark.png') : require('./assets/bg-light.png')}
              style={StyleSheet.absoluteFill} resizeMode="cover" />
            <View style={[styles.drawerHead, { flexDirection: rowDir }]}>
              <Image source={require('./assets/logo.png')} style={{ width: 52, height: 52 }} resizeMode="contain" />
              <View style={{ flex: 1 }}>
                <Text style={[styles.drawerGreeting, { textAlign: align }]}>{t.hello}, {displayName}</Text>
                {!!user.email && <Text style={[styles.drawerEmail, { textAlign: align }]}>{user.email}</Text>}
              </View>
              <TouchableOpacity onPress={() => setShowDrawer(false)} style={styles.drawerClose}>
                <Ionicons name="close" size={24} color={GOLD} />
              </TouchableOpacity>
            </View>
            <View style={styles.drawerDivider} />
            {isAdmin && (
              <TouchableOpacity
                style={[styles.drawerItem, styles.drawerItemAdmin, { flexDirection: rowDir }]}
                onPress={() => { setShowDrawer(false); setShowAdminModal(true); }}>
                <MaterialCommunityIcons name="crown" size={23} color={GOLD} />
                <Text style={[styles.drawerItemText, { color: GOLD, flex: 1, textAlign: align }]}>{t.manageUsers}</Text>
              </TouchableOpacity>
            )}
            {drawerItems.map(item => (
              <TouchableOpacity key={item.id}
                style={[styles.drawerItem, activeTab === item.id && styles.drawerItemActive, { flexDirection: rowDir }]}
                onPress={() => { setActiveTab(item.id); setShowDrawer(false); }}>
                <Ionicons name={item.icon} size={22} color={GOLD} />
                <Text style={[styles.drawerItemText, activeTab === item.id && { color: GOLD }, { flex: 1, textAlign: align }]}>{item.label}</Text>
              </TouchableOpacity>
            ))}
            <View style={{ flex: 1 }} />
            <View style={styles.drawerDivider} />
            <TouchableOpacity style={[styles.drawerItem, { flexDirection: rowDir }]} onPress={() => { setShowDrawer(false); handleSignOut(); }}>
              <Ionicons name="log-out-outline" size={22} color="#EF4444" />
              <Text style={[styles.drawerItemText, { color: '#EF4444', flex: 1, textAlign: align }]}>{t.logout}</Text>
            </TouchableOpacity>
          </Animated.View>
        </View>
      </Modal>

      {/* Gift modal */}
      <Modal visible={showOutOfVoice} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: card }]}>
            <Text style={{ fontSize: 35, textAlign: 'center' }}>🎬</Text>
            <Text style={{ color: fg, fontSize: 20, fontWeight: '900', textAlign: 'center', marginVertical: 10 }}>
              {t.outOfVoiceTitle}
            </Text>
            <Text style={{ color: muted, fontWeight: '700', textAlign: 'center', lineHeight: 24, marginBottom: 16 }}>
              {t.outOfVoiceMsg}
            </Text>
            <TouchableOpacity onPress={watchRewardedAd} disabled={adBusy}
              style={[styles.goldBtn, { width: '100%', opacity: adBusy ? 0.6 : 1 }]}>
              <Text style={styles.goldBtnText}>{adBusy ? t.adLoading : t.watchAdBtn}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setShowOutOfVoice(false); setActiveTab('account'); }}
              style={[styles.goldBtn, { width: '100%', marginTop: 10, backgroundColor: 'transparent', borderWidth: 1, borderColor: GOLD }]}>
              <Text style={[styles.goldBtnText, { color: GOLD }]}>{t.unlimitedPlan} • {t.priceEgp}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setShowOutOfVoice(false)} style={{ marginTop: 14, alignSelf: 'center' }}>
              <Text style={{ color: muted, fontWeight: '800' }}>{t.cancel}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={giftAmount > 0} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.card, { backgroundColor: card, padding: 24, alignItems: 'center' }]}>
            <Text style={{ fontSize: 41, marginBottom: 8 }}>🎁</Text>
            <Text style={{ color: GOLD_DARK, fontSize: 19, fontWeight: '900', textAlign: 'center', marginBottom: 16 }}>
              {t.giftMsg(giftAmount)}
            </Text>
            <TouchableOpacity onPress={() => { setGiftAmount(0); setDoc(doc(db, 'users', user.uid), { pendingGift: 0 }, { merge: true }).catch(() => {}); }} style={[styles.goldBtn, { width: '100%' }]}>
              <Text style={styles.goldBtnText}>{t.claimGift}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {activeTab === 'home' && (
        <ScrollView contentContainerStyle={styles.homeWrap} keyboardShouldPersistTaps="handled">
          <View style={styles.summaryCapsule}>
            <Ionicons name="calendar" size={16} color="#F472B6" />
            <Text style={styles.summaryText}>{t.summary(todayAppointments)}</Text>
          </View>
          <Text style={[styles.mainTitle, { color: fg }]}>{t.speakNow}</Text>
          <Text style={[styles.hintText, { color: muted }]}>{t.hint1}</Text>
          <Text style={[styles.hintText, { color: muted, marginTop: 2 }]}>{t.hint2}</Text>

          <TouchableOpacity onPress={toggleVoice} activeOpacity={0.88} style={[styles.micWrap,{width:micSize+44,height:micSize+44}]}>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.micHalo,
                {
                  opacity: micPulse.interpolate({ inputRange: [0, 1], outputRange: [0.22, isRecording ? 0.62 : 0.42] }),
                  transform: [{ scale: micPulse.interpolate({ inputRange: [0, 1], outputRange: [0.94, isRecording ? 1.1 : 1.04] }) }],
                },
              ]}
            />
            <View pointerEvents="none" style={styles.micOuterRing} />
            <View pointerEvents="none" style={styles.micMiddleRing} />
            <View style={[styles.micCircle,{width:micSize,height:micSize,borderRadius:micSize/2}, isRecording && styles.micCircleRecording]}>
              <View pointerEvents="none" style={styles.micInnerGlow} />
              <View pointerEvents="none" style={styles.micHighlight} />
              <Ionicons name={isRecording ? 'stop' : 'mic-outline'} size={Math.round(micSize*0.42)} color={isRecording ? '#FFE9A8' : GOLD} />
            </View>
          </TouchableOpacity>
          <View style={styles.recordCapsule}>
            <Text style={styles.recordText}>{isRecording ? t.listening : t.tapRecord}</Text>
          </View>
          {(isAdmin || isVip) && (
            <View style={{flexDirection:'row',alignItems:'center',gap:5,marginTop:10}}>
              <MaterialCommunityIcons name="crown" size={14} color={GOLD} />
              <Text style={styles.vipLine}>{isAdmin ? `Admin VIP Unlimited • ${t.open} ∞` : `VIP Unlimited • ${t.open} ∞`}</Text>
            </View>
          )}

          {transcript ? <Text style={styles.transcript}>"{transcript}"</Text> : null}
          {notice ? <Text style={styles.notice}>{notice}</Text> : null}

          <View style={[styles.quickRow, { backgroundColor: card }]}>
            <TextInput value={manualText} onChangeText={setManualText}
              placeholder={t.writeIdea} placeholderTextColor="#7A7264"
              style={{ flex: 1, color: fg, textAlign: align, fontSize: 15 }} />
            <TouchableOpacity onPress={() => { if (manualText.trim()) { analyzeCommand(manualText); setManualText(''); } }}
              style={styles.sendBtn}>
              <Ionicons name="paper-plane" size={17} color="#000" />
            </TouchableOpacity>
          </View>
        </ScrollView>
      )}

      {activeTab === 'appointments' && (
        <View style={{ flex: 1, padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg, textAlign: align }]}>{t.appointments}</Text>
          <ScrollView>
            {appointments.length === 0 && (
              <Text style={[styles.emptyText, { color: muted }]}>{t.noAppointments}</Text>
            )}
            {[...appointments]
              .sort((a, b) => ((a.dayOffset || 0) - (b.dayOffset || 0)) || String(a.time24).localeCompare(String(b.time24)))
              .map(ap => (
                <View key={ap.id} style={[styles.card, { backgroundColor: card, padding: 14, marginBottom: 10 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <TouchableOpacity onPress={() => confirmDelete(ap)} hitSlop={12}>
                      <Ionicons name="trash-outline" size={20} color="#EF4444" />
                    </TouchableOpacity>
                    <View style={{ flex: 1, alignItems: isRTL ? 'flex-end' : 'flex-start', marginHorizontal: 10 }}>
                      <Text style={{ color: fg, fontWeight: '800', fontSize: 16 }}>{ap.title}</Text>
                      <Text style={{ color: GOLD, fontWeight: '900', marginTop: 4, fontSize: 14 }}>
                        ⏰ {ap.dayOffset === 1 ? t.tomorrow : ap.dayOffset === 2 ? t.dayAfter : ap.dayOffset > 2 ? t.inDays(ap.dayOffset) : ap.dayOffset < 0 ? dateLabel(appointmentDate(ap)) : t.todayWord} {formatTime12(ap.time24 || ap.time, language)}
                        {ap.confirmed ? `  •  ${t.confirmedBadge}` : ''}
                      </Text>
                    </View>
                    <TouchableOpacity onPress={() => openEdit(ap)} hitSlop={12} accessibilityLabel={t.editTitle}>
                      <Ionicons name="create-outline" size={23} color={GOLD} />
                    </TouchableOpacity>
                  </View>
                  {contactButtons(ap.title)}
                </View>
              ))}
          </ScrollView>
          <TouchableOpacity onPress={() => setActiveTab('home')} style={styles.fab}>
            <Ionicons name="add" size={28} color="#000" />
          </TouchableOpacity>
        </View>
      )}

      {activeTab === 'analysis' && (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg, textAlign: align }]}>{t.analysis}</Text>
          <View style={[styles.card, { backgroundColor: card, padding: 20, alignItems: 'center', marginBottom: 14 }]}>
            <Text style={{ color: GOLD, fontSize: 45, fontWeight: '900' }}>{completionRate}%</Text>
            <Text style={{ color: muted, fontWeight: '700', marginTop: 4 }}>{t.completionRate}</Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${completionRate}%` }]} />
            </View>
          </View>
          <View style={[styles.statsGrid, { flexDirection: rowDir }]}>
            {[
              { label: t.apptVisit, value: appointments.length, icon: 'calendar-outline' },
              { label: t.confirmedAppts, value: confirmedAppointments, icon: 'checkmark-done-outline' },
              { label: t.upcomingAppts, value: weeklyUpcoming, icon: 'calendar-outline' },
              { label: t.todayAppts, value: todayAppointments, icon: 'time-outline' },
            ].map(s => (
              <View key={s.label} style={[styles.card, styles.statCard, { backgroundColor: card }]}>
                <Ionicons name={s.icon} size={24} color={GOLD} />
                <Text style={{ color: fg, fontSize: 27, fontWeight: '900', marginTop: 6 }}>{s.value}</Text>
                <Text style={{ color: muted, fontWeight: '700', fontSize: 13, marginTop: 2 }}>{s.label}</Text>
              </View>
            ))}
          </View>
          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.weeklyTitle}</Text>
          <View style={[styles.statsGrid, { flexDirection: rowDir }]}>
            {[
              { label: t.weeklyConfirmed, value: weeklyConfirmed, icon: 'checkmark-circle-outline' },
              { label: t.weeklyFollowUps, value: weeklyFollowUps, icon: 'repeat-outline' },
              { label: t.weeklyTotal, value: weeklyTotal, icon: 'list-outline' },
              { label: t.weeklyUpcoming, value: weeklyUpcoming, icon: 'calendar-outline' },
            ].map(s2 => (
              <View key={s2.label} style={[styles.card, styles.statCard, { backgroundColor: card }]}>
                <Ionicons name={s2.icon} size={24} color={GOLD} />
                <Text style={{ color: fg, fontSize: 27, fontWeight: '900', marginTop: 6 }}>{s2.value}</Text>
                <Text style={{ color: muted, fontWeight: '700', fontSize: 13, marginTop: 2 }}>{s2.label}</Text>
              </View>
            ))}
          </View>
          <View style={[styles.card, { backgroundColor: card, padding: 16, marginTop: 14 }]}>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 14, textAlign: align, marginBottom: 12 }}>{t.weeklyApptsPerDay}</Text>
            <View style={{ flexDirection: rowDir, alignItems: 'flex-end', justifyContent: 'space-between', height: 120 }}>
              {weeklyPerDay.map((count, i) => (
                <View key={i} style={{ alignItems: 'center', flex: 1 }}>
                  <Text style={{ color: fg, fontWeight: '900', fontSize: 13, marginBottom: 4 }}>{count}</Text>
                  <View style={{ width: 22, height: Math.max(4, Math.round((count / weeklyMax) * 76)), backgroundColor: GOLD, borderRadius: 5 }} />
                  <Text style={{ color: muted, fontWeight: '700', fontSize: 11, marginTop: 6 }}>{t.weekDays[i]}</Text>
                </View>
              ))}
            </View>
          </View>
        </ScrollView>
      )}

      {activeTab === 'account' && (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg, textAlign: align }]}>{t.account}</Text>
          <View style={[styles.card, { backgroundColor: card, padding: 20, marginBottom: 14 }]}>
            <Text style={{ color: fg, fontSize: 21, fontWeight: '900', textAlign: align }}>{displayName}</Text>
            {!!user.email && (
              <Text style={{ color: muted, fontSize: 14, fontWeight: '700', textAlign: align, marginTop: 5 }}>{user.email}</Text>
            )}
            <View style={styles.drawerDivider} />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ color: muted, fontWeight: '800' }}>{t.currentPlan}</Text>
              <Text style={{ color: GOLD, fontSize: 18, fontWeight: '900' }}>{isVip ? 'VIP Unlimited ∞' : t.basic}</Text>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14 }}>
              <Text style={{ color: muted, fontWeight: '800' }}>{t.voiceBalance}</Text>
              <Text style={{ color: fg, fontSize: 18, fontWeight: '900' }}>{isVip ? t.unlimited : credits}</Text>
            </View>
          </View>
          <Text style={{ color: muted, fontSize: 13, lineHeight: 22, textAlign: align, marginBottom: 14 }}>
            {t.freeTrial}
          </Text>

          <View style={[styles.card, { backgroundColor: card, padding: 20, marginBottom: 14 }]}>
            <Text style={{ color: fg, fontSize: 18, fontWeight: '900', textAlign: align }}>{t.watchAdBtn}</Text>
            <Text style={{ color: muted, fontSize: 14, lineHeight: 22, textAlign: align, marginTop: 6 }}>{t.watchAdDesc}</Text>
            <TouchableOpacity onPress={watchRewardedAd} disabled={adBusy}
              style={[styles.goldBtn, { width: '100%', marginTop: 14, opacity: adBusy ? 0.6 : 1 }]}>
              <Text style={styles.goldBtnText}>{adBusy ? t.adLoading : t.watchAdBtn}</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.card, { backgroundColor: card, padding: 20, marginBottom: 14, borderColor: GOLD, borderWidth: 1 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ color: fg, fontSize: 18, fontWeight: '900' }}>{t.unlimitedPlan} ∞</Text>
              <Text style={{ color: GOLD, fontSize: 17, fontWeight: '900' }}>{t.priceEgp}</Text>
            </View>
            <Text style={{ color: muted, fontSize: 14, lineHeight: 22, textAlign: align, marginTop: 6 }}>{t.unlimitedDesc}</Text>
            {isVip && vipUntil ? (
              <Text style={{ color: GOLD, fontWeight: '800', textAlign: align, marginTop: 10 }}>
                {t.subActive} • {t.subUntil(new Date(vipUntil).toLocaleDateString(isRTL ? 'ar-EG' : 'en-GB'))}
              </Text>
            ) : (
              <>
                {!isVip && (
                  <Text style={{ color: muted, fontWeight: '700', textAlign: align, marginTop: 10 }}>{t.subNone}</Text>
                )}
                <TouchableOpacity onPress={handleSubscribe} style={[styles.goldBtn, { width: '100%', marginTop: 14 }]}>
                  <Text style={styles.goldBtnText}>{t.subscribeBtn}</Text>
                </TouchableOpacity>
              </>
            )}
          </View>

          {!!planNotice && (
            <Text style={{ color: GOLD, fontSize: 14, fontWeight: '800', lineHeight: 23, textAlign: align }}>
              {planNotice}
            </Text>
          )}
          <Text style={{ color: muted, fontSize: 13, lineHeight: 22, textAlign: align, marginTop: 8 }}>
            {t.plansSoon}
          </Text>
        </ScrollView>
      )}

      {activeTab === 'settings' && (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg, textAlign: align }]}>{t.settings}</Text>

          <View style={[styles.card, { backgroundColor: card, padding: 14, marginBottom: 14 }]}>
            <TouchableOpacity onPress={testAlarm} style={styles.goldBtn}>
              <Text style={styles.goldBtnText}>{t.testAlarm}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={checkAlarmHealth} style={{ padding: 10, alignItems: 'center' }}>
              <Text style={{ color: GOLD, fontWeight: '800' }}>{t.healthCheck}</Text>
            </TouchableOpacity>
            {alarmHealth && [
              ['notif', t.healthNotif, () => notifee.openNotificationSettings(ALARM_CHANNEL_ID)],
              ['exact', t.healthExact, () => notifee.openAlarmPermissionSettings()],
              ['battery', t.healthBattery, () => notifee.openBatteryOptimizationSettings()],
            ].map(([key, label, open]) => (
              <TouchableOpacity key={key} onPress={() => open().catch(() => {})}
                style={{ flexDirection: rowDir, alignItems: 'center', gap: 10, paddingVertical: 10 }}>
                <Ionicons name={alarmHealth[key] ? 'checkmark-circle' : 'alert-circle'} size={22}
                  color={alarmHealth[key] ? '#10B981' : '#EF4444'} />
                <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: align }}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.appLanguage}</Text>
          <View style={[styles.optionRow, { flexDirection: rowDir }]}>
            {[{ id: 'ar', label: 'العربية' }, { id: 'en', label: 'English' }].map(o => (
              <TouchableOpacity key={o.id} onPress={() => changeLanguage(o.id)}
                style={[styles.optionChip, { backgroundColor: card }, language === o.id && styles.optionChipActive]}>
                <Text style={{ color: language === o.id ? '#000' : fg, fontWeight: '800' }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.appTheme}</Text>
          <View style={[styles.optionRow, { flexDirection: rowDir }]}>
            <TouchableOpacity onPress={() => changeTheme(true)}
              style={[styles.optionChip, { backgroundColor: card }, isDark && styles.optionChipActive]}>
              <Text style={{ color: isDark ? '#000' : fg, fontWeight: '800' }}>{t.darkMode}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => changeTheme(false)}
              style={[styles.optionChip, { backgroundColor: card }, !isDark && styles.optionChipActive]}>
              <Text style={{ color: !isDark ? '#000' : fg, fontWeight: '800' }}>{t.lightMode}</Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.micPerm}</Text>
          <TouchableOpacity onPress={requestMicPerm} disabled={permStatus.mic}
            style={[styles.card, styles.listCard, { backgroundColor: card, flexDirection: rowDir }]}>
            <Ionicons name="mic-outline" size={26} color={permStatus.mic ? '#10B981' : GOLD} />
            <View style={{ flex: 1, marginHorizontal: 10 }}>
              <Text style={{ color: fg, fontWeight: '800', fontSize: 15, textAlign: align }}>{t.micPerm}</Text>
              <Text style={{ color: muted, fontWeight: '600', fontSize: 13, textAlign: align, marginTop: 2 }}>{t.micPermDesc}</Text>
            </View>
            <Text style={{ color: permStatus.mic ? '#10B981' : GOLD, fontWeight: '900', fontSize: 13 }}>
              {permStatus.mic ? t.permGranted : t.permTapEnable}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity onPress={() => changeDailySummary(!dailySummary)}
            style={[styles.card, styles.listCard, { backgroundColor: card, flexDirection: rowDir }]}>
            <Ionicons name={dailySummary ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
            <View style={{ flex: 1, marginHorizontal: 10 }}>
              <Text style={{ color: fg, fontWeight: '800', fontSize: 15, textAlign: align }}>{t.dailySummary}</Text>
              <Text style={{ color: muted, fontWeight: '600', fontSize: 13, textAlign: align, marginTop: 2 }}>{t.dailySummaryDesc}</Text>
            </View>
          </TouchableOpacity>

          {contactsSyncSection(card, fg, muted)}

          <TouchableOpacity onPress={() => toggleDriveBackup(!driveBackup)}
            style={[styles.card, styles.listCard, { backgroundColor: card, flexDirection: rowDir, opacity: driveBackupBusy ? 0.6 : 1 }]}>
            <Ionicons name={driveBackup ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
            <Text style={{ color: fg, fontWeight: '700', fontSize: 15, flex: 1, textAlign: align, marginHorizontal: 10 }}>
              {t.backupTitle}
            </Text>
          </TouchableOpacity>
          {!!driveBackupNotice && (
            <Text style={{
              color: driveBackupNotice.includes('✓') ? '#10B981' : '#EF4444',
              fontWeight: '700', fontSize: 13, textAlign: align, marginBottom: 10,
            }}>
              {driveBackupNotice}
            </Text>
          )}

          <TouchableOpacity onPress={() => setShowTerms(true)}
            style={[styles.card, styles.listCard, { backgroundColor: card }]}>
            <Ionicons name="document-text-outline" size={24} color={GOLD} />
            <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: align, marginHorizontal: 10 }}>{t.termsTitle}</Text>
          </TouchableOpacity>

          <TouchableOpacity onPress={() => setActiveTab('home')} style={[styles.goldBtn, { marginTop: 22 }]}>
            <Text style={styles.goldBtnText}>{t.confirmSave}</Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      {/* Admin modal */}
      <Modal visible={showAdminModal} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={[styles.card, { backgroundColor: card, width: '100%', maxHeight: '85%', padding: 18 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 }}>
              <TouchableOpacity onPress={() => setShowAdminModal(false)}><Ionicons name="close" size={24} color={fg} /></TouchableOpacity>
              <Text style={{ color: GOLD, fontWeight: '900', fontSize: 17 }}>{t.manageUsers} ({allUsers.length})</Text>
            </View>
            <ScrollView>
              {allUsers.map(u => {
                const c = Number(u.voiceCredits ?? FREE_TRIAL_CREDITS);
                const nOn = u.notificationsEnabled !== false;
                return (
                  <View key={u.uid} style={[styles.card, { backgroundColor: bg, padding: 12, marginBottom: 10 }]}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { notificationsEnabled: !nOn }, { merge: true }).catch(() => {})}
                        style={{ padding: 8, borderRadius: 10, backgroundColor: nOn ? 'rgba(16,185,129,0.13)' : 'rgba(239,68,68,0.13)' }}>
                        <Ionicons name={nOn ? 'notifications' : 'notifications-off'} size={20} color={nOn ? '#10B981' : '#EF4444'} />
                      </TouchableOpacity>
                      <View>
                        <Text style={{ color: fg, fontWeight: '800' }}>{u.displayName || u.email || u.uid}</Text>
                        {!!u.phone && <Text style={{ color: GOLD, fontWeight: '700', fontSize: 13 }}>{u.phone}</Text>}
                      </View>
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { voiceCredits: Math.max(0, c - 1) }, { merge: true }).catch(() => {})} style={styles.stepBtn}>
                        <Text style={{ color: GOLD, fontWeight: '900', fontSize: 19 }}>-</Text>
                      </TouchableOpacity>
                      <Text style={{ color: GOLD, fontWeight: '900', fontSize: 17 }}>{c} {t.token}</Text>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { voiceCredits: c + 1 }, { merge: true }).catch(() => {})}
                        style={[styles.stepBtn, { backgroundColor: GOLD }]}>
                        <Text style={{ color: '#000', fontWeight: '900', fontSize: 19 }}>+</Text>
                      </TouchableOpacity>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity
                        onPress={() => { const amt = parseInt(giftInputs[u.uid] || '20', 10) || 20; setDoc(doc(db, 'users', u.uid), { voiceCredits: c + amt, pendingGift: amt }, { merge: true }).catch(() => {}); }}
                        style={[styles.goldBtn, { flex: 1, paddingVertical: 8 }]}>
                        <Text style={styles.goldBtnText}>{t.sendGift}</Text>
                      </TouchableOpacity>
                      <TextInput value={giftInputs[u.uid] || ''} onChangeText={v => setGiftInputs({ ...giftInputs, [u.uid]: v })}
                        placeholder="20" placeholderTextColor="#7A7264" keyboardType="numeric"
                        style={[styles.input, { width: 65, marginBottom: 0, textAlign: 'center', color: fg }]} />
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Terms modal (from Settings) */}
      <Modal visible={showTerms} animationType="slide" onRequestClose={() => setShowTerms(false)}>
        <AppBackground dark>
        <SafeAreaView style={[styles.container, { direction: dir }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 18 }}>
            <TouchableOpacity onPress={() => setShowTerms(false)} style={styles.drawerClose}>
              <Ionicons name="close" size={24} color={GOLD} />
            </TouchableOpacity>
            <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 17, flex: 1, textAlign: 'center' }}>{t.termsTitle}</Text>
            <View style={{ width: 38 }} />
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: 28 }}>
            {termsBody}
          </ScrollView>
        </SafeAreaView>
        </AppBackground>
      </Modal>

      {alarmModal}
      {dialCodePickerModal}
      {followUpModal}
      {editModal}
      <VoiceConfirmSheet visible={!!aiPreview} color={isDark ? '#14110A' : '#FFFFFF'}
        onCancel={() => { setAiPreview(null); setTranscript(''); }}>
          {aiPreview && (
            <View>
              {!!transcript && <Text style={styles.transcript}>"{transcript}"</Text>}
              {!!notice && <Text style={styles.notice}>{notice}</Text>}
              <Text style={{ color: GOLD, fontWeight: '900', marginBottom: 8, textAlign: align }}>
                {`📅 ${t.appointment} ${isRTL ? (aiPreview.dateLabel || '') : ''}`}
              </Text>
              <TextInput value={aiPreview.title} onChangeText={(v) => setAiPreview({ ...aiPreview, title: v })}
                placeholder={t.title} placeholderTextColor="#7A7264"
                style={[styles.input, { color: fg, textAlign: align }]} />
              <TextInput value={aiPreview.time24} onChangeText={(v) => setAiPreview({ ...aiPreview, time24: v })}
                placeholder={t.timePh} placeholderTextColor="#7A7264" keyboardType="numbers-and-punctuation"
                style={[styles.input, { color: fg, textAlign: 'center' }]} />
              {aiPreview.periodOptions && (
                <View style={{ flexDirection: rowDir, gap: 8, marginBottom: 10 }}>
                  {aiPreview.periodOptions.map((o, i) => {
                    const on = !aiPreview.needsPeriod && aiPreview.periodIndex === i;
                    return (
                      <TouchableOpacity key={o.label} style={[styles.optionChip, { flex: 1 }, on && styles.optionChipActive]}
                        onPress={() => { setNotice(''); setAiPreview({ ...aiPreview, needsPeriod: false, periodIndex: i,
                          triggerDate: o.date, time24: formatTime12(o.date, language), dateLabel: dateLabel(o.date) }); }}>
                        <Text style={{ color: on ? '#000' : fg, fontWeight: '800', textAlign: 'center' }}>
                          {isRTL ? o.label : (i === 0 ? 'AM / noon' : 'PM / night')}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
              {!!previewConflict && <Text style={styles.conflictText}>{previewConflict}</Text>}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity onPress={() => { setAiPreview(null); setTranscript(''); }}
                  style={[styles.goldBtn, { flex: 1, backgroundColor: 'rgba(239,68,68,0.13)' }]}>
                  <Text style={[styles.goldBtnText, { color: '#EF4444' }]}>{t.cancel}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={savePreviewItem} style={[styles.goldBtn, { flex: 2 }]}>
                  <Text style={styles.goldBtnText}>{previewConflict ? t.saveAnyway : t.confirmSave}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
      </VoiceConfirmSheet>
      {contactPickerModal}

      {/* Bottom tab bar: الرئيسية، مواعيدي، تحليل الأداء (RTL from the right) */}
      <View style={styles.tabBarWrap}><View style={[styles.tabBar, { backgroundColor: '#100E09', flexDirection: rowDir }]}>
        {[
          { id: 'home', label: t.home, icon: 'home' },
          { id: 'appointments', label: t.appointments, icon: 'calendar' },
          { id: 'analysis', label: t.analysis, icon: 'stats-chart' },
        ].map(tab => (
          <TouchableOpacity key={tab.id} onPress={() => setActiveTab(tab.id)} style={[styles.tabItem, activeTab === tab.id && styles.tabItemActive]}>
            <Ionicons name={tab.icon} size={22} color={activeTab === tab.id ? GOLD : '#8A8172'} />
            <Text style={{ color: activeTab === tab.id ? GOLD : '#8A8172', fontSize: 12, fontWeight: '800', marginTop: 3 }}>{tab.label}</Text>
          </TouchableOpacity>
        ))}
      </View></View>
    </SafeAreaView>
    </AppBackground>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10 },
  iconBtn: { padding: 6 },
  adminBadge: { backgroundColor: GOLD, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, flexDirection: 'row', alignItems: 'center', gap: 4 },

  welcomeWrap: {
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 28,
  },
  welcomeLogo: { width: 210, height: 210 },
  welcomeName: { fontSize: 46, fontWeight: '900', textAlign: 'center', marginTop: 14 },
  welcomeSlogan: { color: '#FFFFFF', fontSize: 30, fontWeight: '900', textAlign: 'center', marginTop: 26 },
  welcomeSub: { color: '#B8AE9C', fontSize: 17, fontWeight: '700', textAlign: 'center', marginTop: 10 },
  welcomeBarTrack: {
    width: '68%', height: 4, borderRadius: 2, marginTop: 72,
    backgroundColor: 'rgba(245,184,46,0.22)', overflow: 'hidden',
  },
  welcomeBarFill: { height: '100%', borderRadius: 2, backgroundColor: GOLD },
  loginWrap: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 28 },
  loginLogo: { width: 150, height: 150, marginBottom: 2 },
  loginName: { fontSize: 39, fontWeight: '900', textAlign: 'center' },
  loginSlogan: { color: '#FFFFFF', fontSize: 25, fontWeight: '900', textAlign: 'center', marginTop: 12 },
  loginSub: { color: '#B8AE9C', fontSize: 14, textAlign: 'center', marginTop: 6, marginBottom: 22 },
  loginForm: { width: '100%', maxWidth: 420 },
  fieldLabel: { color: '#FFFFFF', fontWeight: '800', fontSize: 14, textAlign: 'right', marginBottom: 8, marginTop: 6 },
  inputRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.4)', borderRadius: 14, paddingHorizontal: 14,
    paddingVertical: 4, backgroundColor: '#171410', marginBottom: 8,
  },
  inputFlex: { flex: 1, color: '#FFFFFF', textAlign: 'right', fontSize: 15, paddingVertical: 10 },
  authError: { color: '#EF4444', fontSize: 13, fontWeight: '700', textAlign: 'right', marginVertical: 8 },
  orRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 16 },
  orLine: { flex: 1, height: 1, backgroundColor: 'rgba(245,184,46,0.3)' },
  orText: { color: '#B8AE9C', fontWeight: '700', fontSize: 13 },
  googleBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
    backgroundColor: '#FFFFFF', borderRadius: 14, paddingVertical: 13,
  },
  googleG: { color: '#4285F4', fontSize: 19, fontWeight: '900' },
  googleText: { color: '#1A160E', fontWeight: '800', fontSize: 15 },
  linkBtn: { marginTop: 14, alignItems: 'center' },

  homeWrap: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 24 },
  mainTitle: { fontSize: 33, marginTop: 22, fontWeight: '900', textAlign: 'center' },
  screenTitle: { fontSize: 25, fontWeight: '900', textAlign: 'right', marginBottom: 14 },
  subText: { fontSize: 14, textAlign: 'center', marginTop: 8 },
  hintText: { fontSize: 13, textAlign: 'center', marginTop: 6 },
  micWrap: {
    width: 210, height: 210, marginTop: 18,
    alignItems: 'center', justifyContent: 'center',
  },
  micHalo: {
    position: 'absolute', width: 196, height: 196, borderRadius: 98,
    backgroundColor: 'rgba(245,184,46,0.16)',
    shadowColor: GOLD, shadowOpacity: 0.9, shadowRadius: 42, shadowOffset: { width: 0, height: 0 },
    elevation: 18,
  },
  micOuterRing: {
    position: 'absolute', width: 190, height: 190, borderRadius: 95,
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.28)',
  },
  micMiddleRing: {
    position: 'absolute', width: 166, height: 166, borderRadius: 83,
    borderWidth: 1.5, borderColor: 'rgba(255,217,120,0.48)',
    backgroundColor: 'rgba(245,184,46,0.045)',
  },
  micCircle: {
    borderWidth: 2, borderColor: GOLD,
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#050505',
    shadowColor: GOLD, shadowOpacity: 0.72, shadowRadius: 30, shadowOffset: { width: 0, height: 0 },
    elevation: 16, overflow: 'hidden',
  },
  micCircleRecording: {
    borderColor: '#FFE9A8', backgroundColor: '#332106',
    shadowOpacity: 0.95, shadowRadius: 38,
  },
  micInnerGlow: {
    position: 'absolute', width: 104, height: 104, borderRadius: 52,
    backgroundColor: 'rgba(245,184,46,0.16)',
    borderWidth: 1, borderColor: 'rgba(255,233,168,0.28)',
  },
  micHighlight: {
    position: 'absolute', top: 13, left: 25, width: 58, height: 24, borderRadius: 29,
    backgroundColor: 'rgba(255,240,196,0.16)', transform: [{ rotate: '-18deg' }],
  },
  transcript: { color: GOLD, marginTop: 14, fontWeight: '700', textAlign: 'center' },
  notice: { color: '#EF4444', marginTop: 14, fontWeight: '800', textAlign: 'center' },
  exampleText: { fontSize: 13, textAlign: 'center', marginTop: 26, marginBottom: 8 },
  quickRow: {
    flexDirection: 'row', alignItems: 'center', borderRadius: 26, borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.55)', paddingHorizontal: 14, paddingVertical: 8, width: '90%', marginTop: 26,
  },
  sendBtn: { backgroundColor: GOLD, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginLeft: 8 },

  card: { borderRadius: 20, borderWidth: 1, borderColor: 'rgba(245,184,46,0.4)' },
  listCard: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    marginBottom: 10, padding: 14,
  },
  input: { borderWidth: 1, borderColor: 'rgba(245,184,46,0.4)', borderRadius: 14, padding: 12, marginBottom: 12 },
  goldBtn: { backgroundColor: GOLD, borderRadius: 14, paddingVertical: 13, alignItems: 'center' },
  goldBtnText: { color: '#000', fontWeight: '900', fontSize: 15 },
  emptyText: { textAlign: 'center', marginTop: 40, fontWeight: '700' },
  fab: {
    position: 'absolute', bottom: 18, left: 18, width: 56, height: 56, borderRadius: 28,
    backgroundColor: GOLD, alignItems: 'center', justifyContent: 'center', elevation: 8,
  },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  filterChip: {
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.45)', borderRadius: 20,
    paddingHorizontal: 14, paddingVertical: 7,
  },
  filterChipActive: { backgroundColor: GOLD, borderColor: GOLD },
  progressTrack: {
    width: '100%', height: 10, borderRadius: 5, backgroundColor: 'rgba(245,184,46,0.15)',
    marginTop: 16, overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: GOLD, borderRadius: 5 },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  statCard: { width: '47%', padding: 16, alignItems: 'center' },
  settingsLabel: { fontWeight: '900', fontSize: 15, textAlign: 'right', marginTop: 18, marginBottom: 10 },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  optionChip: {
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.45)', borderRadius: 14,
    paddingHorizontal: 14, paddingVertical: 10,
  },
  optionChipActive: { backgroundColor: GOLD, borderColor: GOLD },
  stepBtn: {
    width: 38, height: 38, borderRadius: 12, borderWidth: 1.5, borderColor: GOLD,
    alignItems: 'center', justifyContent: 'center',
  },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.85)', justifyContent: 'center', alignItems: 'center', padding: 20 },

  drawerBackdrop: { flex: 1, flexDirection: 'row', backgroundColor: 'rgba(0,0,0,0.7)' },
  drawer: {
    width: '78%', maxWidth: 330, backgroundColor: '#0B0906', paddingHorizontal: 20,
    paddingTop: 48, paddingBottom: 26, borderLeftWidth: 1, borderColor: 'rgba(245,184,46,0.45)',
  },
  drawerHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  drawerGreeting: { color: '#FFFFFF', fontSize: 22, fontWeight: '900', textAlign: 'right', lineHeight: 31 },
  drawerEmail: { color: '#B8AE9C', fontSize: 13.5, fontWeight: '700', textAlign: 'right', marginTop: 4 },
  drawerClose: {
    width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.4)', backgroundColor: 'rgba(245,184,46,0.08)',
  },
  drawerDivider: { height: 1, backgroundColor: 'rgba(245,184,46,0.3)', marginVertical: 18 },
  drawerItem: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    paddingVertical: 13, paddingHorizontal: 12, borderRadius: 14, marginBottom: 4,
  },
  drawerItemAdmin: {
    backgroundColor: 'rgba(122,82,8,0.42)', borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.62)', marginBottom: 8,
  },
  drawerItemActive: { backgroundColor: 'rgba(245,184,46,0.14)', borderWidth: 1, borderColor: 'rgba(245,184,46,0.5)' },
  drawerItemText: { color: '#FFFFFF', fontSize: 17, fontWeight: '800' },

  tabBarWrap: { alignItems: 'center', paddingBottom: 14, paddingTop: 6 },
  tabBar: {
    flexDirection: 'row', justifyContent: 'space-around', width: '92%', paddingVertical: 8, paddingHorizontal: 6,
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.55)', borderRadius: 28,
  },
  tabItem: { alignItems: 'center', flex: 1, paddingVertical: 6, borderRadius: 22 },
  tabItemActive: { backgroundColor: 'rgba(122,82,8,0.55)' },
  summaryCapsule: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, width: '70%',
    backgroundColor: '#100E09', borderWidth: 1, borderColor: 'rgba(245,184,46,0.55)',
    borderRadius: 24, paddingVertical: 10, paddingHorizontal: 14,
  },
  summaryText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '800', textAlign: 'center' },
  recordCapsule: {
    width: '45%', alignItems: 'center', backgroundColor: '#100E09', borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.55)', borderRadius: 24, paddingVertical: 9, marginTop: 4,
  },
  recordText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  vipLine: { color: GOLD, fontSize: 13, fontWeight: '800' },
  alarmLogoRing: { width: 136, height: 136, borderRadius: 68, borderWidth: 2, borderColor: GOLD, alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  alarmCardGlow: { alignSelf: 'stretch', alignItems: 'center', borderWidth: 2, borderColor: GOLD, elevation: 8, shadowColor: GOLD },
  alarmPeriod: { color: GOLD, fontSize: 18, fontWeight: '800', marginHorizontal: 6, marginBottom: 10 },
  alarmDivider: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', marginTop: 12, gap: 10 },
  alarmLine: { flex: 1, height: 1, backgroundColor: GOLD, opacity: 0.4 },
  alarmHoldHint: { color: '#E5DCC8', fontSize: 12, marginTop: 2 },
  stepRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 6 },
  editStepBtn: { width: 48, height: 48, borderRadius: 24, backgroundColor: GOLD, alignItems: 'center', justifyContent: 'center' },
  conflictText: { color: '#FBBF24', fontWeight: '800', textAlign: 'center', marginVertical: 8 },
  alarmWrap: {
    flex: 1, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 28,
  },
  alarmLogo: { width: 150, height: 150, marginBottom: 26 },
  alarmCard: {
    alignSelf: 'stretch', alignItems: 'center',
    backgroundColor: 'rgba(16,14,9,0.88)', borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.55)', borderRadius: 26,
    paddingVertical: 22, paddingHorizontal: 20,
  },
  alarmTime: { color: GOLD, fontSize: 58, fontWeight: '900', textAlign: 'center' },
  alarmTitle: { color: '#FFFFFF', fontSize: 26, fontWeight: '900', textAlign: 'center', lineHeight: 38, marginTop: 6 },
  alarmNow: { color: '#B8AE9C', fontSize: 17, fontWeight: '800', textAlign: 'center', marginTop: 8 },
  alarmRoundRow: {
    flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'center',
    gap: 34, marginTop: 44,
  },
  alarmRoundItem: { alignItems: 'center', gap: 10 },
  alarmConfirmBtn: {
    width: 96, height: 96, borderRadius: 48, backgroundColor: GOLD,
    alignItems: 'center', justifyContent: 'center', elevation: 12,
    shadowColor: GOLD, shadowOpacity: 0.65, shadowRadius: 24, shadowOffset: { width: 0, height: 0 },
  },
  alarmRoundBtn: {
    width: 72, height: 72, borderRadius: 36, marginTop: 12,
    backgroundColor: 'rgba(16,14,9,0.9)', borderWidth: 1.5,
    borderColor: 'rgba(245,184,46,0.6)',
    alignItems: 'center', justifyContent: 'center',
  },
  alarmRoundCancel: { borderColor: 'rgba(239,68,68,0.7)' },
  alarmRoundLabel: { color: '#FFFFFF', fontWeight: '900', fontSize: 17 },
  alarmSnoozeRow: { flexDirection: 'row', gap: 10, width: '100%', marginTop: 40 },
  alarmSnoozeChip: {
    flex: 1, borderWidth: 1.5, borderColor: 'rgba(245,184,46,0.6)', borderRadius: 24,
    paddingVertical: 14, alignItems: 'center', backgroundColor: 'rgba(16,14,9,0.9)',
  },
  alarmSnoozeText: { color: GOLD, fontWeight: '900', fontSize: 17 },
});

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <AppBackground dark>
        <SafeAreaView style={[styles.container, styles.center, { padding: 24 }]}>
          <LogoName size={64} fontSize={27} />
          <Text style={{ color: '#FFFFFF', fontSize: 16, textAlign: 'center', lineHeight: 26, marginTop: 18 }}>
            {'حصلت مشكلة أثناء فتح التطبيق. اقفله وافتحه تاني، ولو استمرت ابعت صورة الشاشة دي للدعم.\nSomething went wrong opening the app. Close and reopen it; if it persists, send this screenshot to support.'}
          </Text>
          <Text style={{ color: '#8A8172', fontSize: 12, textAlign: 'center', marginTop: 14 }}>
            {String(this.state.error && this.state.error.message ? this.state.error.message : this.state.error)}
          </Text>
        </SafeAreaView>
        </AppBackground>
      );
    }
    return this.props.children;
  }
}

function RootContent() {
  return (
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}

export default function Root() {
  return (
    <SafeAreaProvider>
      <RootContent />
    </SafeAreaProvider>
  );
}
