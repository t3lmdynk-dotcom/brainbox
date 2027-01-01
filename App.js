import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet, Text, View, TouchableOpacity, TextInput, Image,
  ScrollView, Modal, SafeAreaView, StatusBar, ImageBackground, I18nManager, Animated, Dimensions,
  Platform, Vibration, Linking, AppState, PermissionsAndroid, Alert
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Audio } from 'expo-av';
import notifee, {
  AndroidImportance, AndroidCategory, AndroidVisibility,
  AndroidNotificationSetting, TriggerType, AlarmType, EventType,
} from '@notifee/react-native';
import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import mobileAds, { RewardedAd, RewardedAdEventType, AdEventType, TestIds } from 'react-native-google-mobile-ads';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Contacts from 'expo-contacts';
import * as Location from 'expo-location';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth, initializeAuth, getReactNativePersistence, onAuthStateChanged,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut,
  sendPasswordResetEmail, GoogleAuthProvider, signInWithCredential
} from 'firebase/auth';
import { analyzeCommand as parseCommand } from './commandParser';
import { COUNTRIES, MANUAL_CITIES, PRAYER_KEYS, PRAYER_NAMES, countryByCode, detectCountryCode, prayerTimesFor } from './prayerTimes';
import {
  getFirestore, initializeFirestore, memoryLocalCache, memoryLruGarbageCollector,
  collection, updateDoc, deleteDoc, doc, setDoc,
  query, where, onSnapshot, serverTimestamp, increment
} from 'firebase/firestore';

I18nManager.allowRTL(true);

// ---- Full-screen reminder alarms (Notifee) ----
const ALARM_CHANNEL_ID = 'brainbox-alarms-v2'; // v2: bell ringtone (channels are immutable)
const ADHAN_CHANNEL_ID = 'brainbox-adhan-v1'; // prayer only: bundled adhan recording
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

async function ensureAdhanChannel() {
  if (Platform.OS !== 'android') return ADHAN_CHANNEL_ID;
  return notifee.createChannel({
    id: ADHAN_CHANNEL_ID,
    name: 'BrainBox adhan',
    importance: AndroidImportance.HIGH,
    sound: 'adhan',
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
async function scheduleReminderNotification({ title, body, timestamp, data }) {
  const channelId = await ensureReminderChannel();
  return createExactTrigger({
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
async function scheduleAlarmNotification({ title, body, timestamp, data }) {
  const channelId = await ensureAlarmChannel();
  const notification = {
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

// Prayer (adhan) reminder: a full-screen mosque alarm, like the
// appointment alarm. It launches over the lock screen (fullScreenAction
// + showWhenLocked/turnScreenOn in the manifest), plays the bundled
// adhan recording (assets/adhan.mp3, Sheikh Abdul Basit Abdus Samad), and
// names the prayer. The user can ask to be alerted a few minutes before
// the prayer and can switch each of the five prayers on/off separately.
const ADHAN_ID_PREFIX = 'brainbox-adhan-';
const PRAYER_LEAD_OPTIONS = [0, 5, 10, 15, 30];
const DEFAULT_PRAYER_SETTINGS = {
  leadMinutes: 0,
  enabled: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
};
function normalizePrayerSettings(value) {
  const raw = value && typeof value === 'object' ? value : {};
  const lead = PRAYER_LEAD_OPTIONS.includes(Number(raw.leadMinutes))
    ? Number(raw.leadMinutes) : 0;
  const enabled = {};
  for (const key of PRAYER_KEYS) {
    enabled[key] = !raw.enabled || raw.enabled[key] !== false;
  }
  return { leadMinutes: lead, enabled };
}
async function scheduleAdhanNotification({ id, title, body, timestamp, prayerKey, prayerName, prayerTime, leadMinutes }) {
  const channelId = await ensureAdhanChannel();
  return createExactTrigger({
    id,
    title,
    body,
    data: {
      type: 'adhan', title, body, time: String(prayerTime),
      prayerKey, prayerName, prayerTime: String(prayerTime),
      leadMinutes: String(leadMinutes || 0),
    },
    android: {
      channelId,
      importance: AndroidImportance.HIGH,
      category: AndroidCategory.ALARM,
      visibility: AndroidVisibility.PUBLIC,
      sound: 'adhan',
      vibrationPattern: [300, 600, 300, 600, 300, 600],
      ongoing: true,
      autoCancel: false,
      loopSound: false,
      showTimestamp: true,
      timestamp,
      pressAction: { id: 'default', launchActivity: 'default' },
      fullScreenAction: { id: 'default', launchActivity: 'default' },
    },
    ios: { sound: 'adhan.mp3', foregroundPresentationOptions: { alert: true, badge: true, sound: true } },
  }, timestamp);
}

// (Re)schedule the daily adhan alarms from locally computed prayer times,
// honoring the lead time and per-prayer switches. Called on launch, on
// foreground, and whenever the toggle, area, language, or prayer
// options change. Old adhan triggers are cleared first so nothing
// duplicates. A long rolling horizon is scheduled every time, so prayer
// times keep updating by themselves day after day even if the user does
// not open the app for a long stretch: each day's five prayers are
// precomputed for its own date (they shift by a minute or so daily).
// Android gets 60 days (<=300 triggers); iOS caps pending local
// notifications at 64, so it gets 12 days (<=60 triggers).
async function rescheduleAdhan({ enabled, countryCode, lang, settings, location, locationLabel }) {
  try {
    const ids = await notifee.getTriggerNotificationIds();
    const old = (ids || []).filter((id) => String(id).startsWith(ADHAN_ID_PREFIX));
    if (old.length) await notifee.cancelTriggerNotifications(old).catch(() => {});
  } catch (e) {}
  if (!enabled) return;
  const opts = normalizePrayerSettings(settings);
  const country = countryByCode(countryCode);
  const names = PRAYER_NAMES[lang === 'en' ? 'en' : 'ar'];
  const now = Date.now();
  const horizonDays = Platform.OS === 'ios' ? 12 : 60;
  for (let offset = 0; offset < horizonDays; offset += 1) {
    const day = new Date();
    day.setDate(day.getDate() + offset);
    const times = prayerTimesFor(country, day, location);
    const stamp = `${day.getFullYear()}${String(day.getMonth() + 1).padStart(2, '0')}${String(day.getDate()).padStart(2, '0')}`;
    for (const key of PRAYER_KEYS) {
      if (!opts.enabled[key]) continue;
      const prayerAt = times[key].getTime();
      let fireAt = prayerAt - opts.leadMinutes * 60000;
      // If the lead moment just passed but the prayer is still ahead
      // (e.g. the user just picked a longer lead), alert right away
      // instead of silently skipping this prayer.
      if (fireAt <= now && prayerAt > now) fireAt = now + 5000;
      if (fireAt <= now) continue;
      const name = names[key];
      const timeLabel = formatTime12(times[key], lang);
      const lead = opts.leadMinutes;
      await scheduleAdhanNotification({
        id: `${ADHAN_ID_PREFIX}${stamp}-${key}`,
        title: lang === 'en' ? `🕌 Adhan — ${name}` : `🕌 الأذان — ${name}`,
        body: lead > 0
          ? (lang === 'en'
            ? `${name} adhan in ${lead} minutes (${timeLabel}) — ${locationLabel || `${country.cityEn}, ${country.nameEn}`}`
            : `أذان ${name} بعد ${lead} دقيقة (${timeLabel}) — ${locationLabel || `${country.cityAr}، ${country.nameAr}`}`)
          : (lang === 'en'
            ? `It is time for ${name} (${timeLabel}) — ${locationLabel || `${country.cityEn}, ${country.nameEn}`}`
            : `حان الآن أذان ${name} (${timeLabel}) — ${locationLabel || `${country.cityAr}، ${country.nameAr}`}`),
        timestamp: fireAt,
        prayerKey: key,
        prayerName: name,
        prayerTime: prayerAt,
        leadMinutes: lead,
      }).catch(() => {});
    }
  }
}

// ---- Client follow-up, contacts matching, daily summary (2.1.6) ----
// Contacts are read on-device only (expo-contacts) and never uploaded.
function normalizeNameForMatch(text) {
  return String(text || '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/ـ/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function nameTokens(text) {
  return normalizeNameForMatch(text).split(' ')
    .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
    .filter((w) => w.length >= 2);
}
// Match a task/appointment title against on-device contacts. Returns
// contacts sorted best-first; empty when nothing plausibly matches.
function matchContacts(title, contacts) {
  const titleNorm = normalizeNameForMatch(title);
  const titleTokens = new Set(nameTokens(title));
  if (!titleNorm || !contacts || !contacts.length) return [];
  const scored = [];
  for (const c of contacts) {
    if (!c || !c.name || !c.numbers || !c.numbers.length) continue;
    const cNorm = normalizeNameForMatch(c.name);
    const cTokens = nameTokens(c.name);
    if (!cTokens.length) continue;
    let score = 0;
    if (cNorm && titleNorm.includes(cNorm)) score = 100 + cTokens.length;
    else if (cTokens.every((w) => titleTokens.has(w))) score = 80 + cTokens.length;
    else if (cTokens[0].length >= 3 && titleTokens.has(cTokens[0])) score = 50;
    else if (cTokens.some((w) => w.length >= 4 && titleTokens.has(w))) score = 40;
    if (score) scored.push({ ...c, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 8);
}
function intlDigits(number) {
  let d = String(number || '').replace(/[^0-9+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  // Egyptian local mobile 01xxxxxxxxx -> 20 1xxxxxxxxx for WhatsApp.
  if (/^01[0-9]{9}$/.test(d)) d = `20${d.slice(1)}`;
  return d;
}

// ---- Google Contacts sync (People API, read + write, on-device cache) ----
// Like Truecaller-style account sync: with the user's permission we read
// their Google account contacts and merge them with device contacts for
// call/WhatsApp matching, and new/edited clients saved in the app are
// written back to their Google account. Nothing goes to our server; the
// merged list is cached only in AsyncStorage on this device.
const GOOGLE_CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts';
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
  const created = ap && ap.createdAt && typeof ap.createdAt.seconds === 'number'
    ? new Date(ap.createdAt.seconds * 1000) : new Date();
  const d = new Date(created.getFullYear(), created.getMonth(), created.getDate());
  d.setDate(d.getDate() + (Number(ap && ap.dayOffset) || 0));
  const m = /^(\d{1,2}):(\d{2})/.exec(String((ap && (ap.time24 || ap.time)) || '09:00'));
  d.setHours(m ? parseInt(m[1], 10) : 9, m ? parseInt(m[2], 10) : 0, 0, 0);
  return d;
}
const DAILY_ID_PREFIX = 'brainbox-daily-';
// Local 8am summary of today's appointments + remaining tasks, for today
// (if still ahead) and tomorrow. Re-scheduled whenever data changes, so
// the text is fresh. This is the in-app version until WhatsApp Business
// sending is set up.
async function rescheduleDailySummary({ enabled, appointments, tasks, lang }) {
  try {
    const ids = await notifee.getTriggerNotificationIds();
    const old = (ids || []).filter((id) => String(id).startsWith(DAILY_ID_PREFIX));
    if (old.length) await notifee.cancelTriggerNotifications(old).catch(() => {});
  } catch (e) {}
  if (!enabled) return;
  const channelId = await ensureReminderChannel();
  const remaining = (tasks || []).filter((tk) => !tk.completed).length;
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
        ? `You have ${sameDay.length} appointments today and ${remaining} tasks remaining.${first}`
        : `عندك ${sameDay.length} مواعيد النهاردة و${remaining} مهام متبقية.${first}`,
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
    if (!n || !n.data || (n.data.type !== 'alarm' && n.data.type !== 'adhan')) return;
    if (type === EventType.DELIVERED || type === EventType.PRESS || type === EventType.ACTION_PRESS) {
      await AsyncStorage.setItem(PENDING_ALARM_KEY, JSON.stringify({
        id: n.id,
        type: n.data.type,
        appointmentId: n.data.appointmentId || '',
        title: n.data.title || n.title || '',
        body: n.data.body || n.body || '',
        prayerKey: n.data.prayerKey || '',
        prayerName: n.data.prayerName || '',
        prayerTime: Number(n.data.prayerTime) || Number(n.data.time) || Date.now(),
        leadMinutes: Number(n.data.leadMinutes) || 0,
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
// cache (below) so tasks/appointments/profile survive app restarts offline.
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
    setupTitle: 'إعداد التطبيق',
    setupSub: 'اختار إعداداتك وابدأ على طول.',
    micPerm: 'الميكروفون', micPermDesc: 'لازم عشان تسجل مهامك ومواعيدك بصوتك.',
    prayerAlertsLabel: 'تنبيه أوقات الصلاة',
    prayerLeadLabel: 'التنبيه قبل الصلاة بـ',
    prayerLeadAtTime: 'في المعاد',
    prayerLeadMinutes: (n) => `${n} دقيقة`,
    prayerEachLabel: 'تنبيه كل صلاة',
    adhanTitle: 'حان الآن أذان',
    adhanNow: 'حان الآن أذان',
    adhanInMinutes: (n) => `الأذان بعد ${n} دقيقة`,
    closeAlarm: 'إغلاق',
    requiredPerms: 'أذونات أساسية للتشغيل',
    notifPerm: 'الإشعارات', notifPermDesc: 'عشان توصلك تنبيهات المواعيد.',
    exactPermDesc: 'عشان التذكير يطلع في معاده بالظبط.',
    fullScreenPermDesc: 'عشان التنبيه يظهر بملء الشاشة وبصوت في المعاد.',
    backgroundPerm: 'التشغيل في الخلفية', backgroundPermDesc: 'استثناء التطبيق من توفير البطارية عشان التذكير ما يتأخرش.',
    permGranted: 'مفعّل ✓', permTapEnable: 'اضغط للتفعيل',
    setupStart: 'ابدأ استخدام BrainBox',
    bgStatus: 'التشغيل في الخلفية والشاشة الكاملة',
    bgStatusNote: 'دي إعدادات أساسية لتشغيل التذكير، وحالتها بتتظبط من أول إعداد للتطبيق.',
    loginSub: 'مساعدك الصوتي لتنظيم مهامك ومواعيدك',
    email: 'البريد الإلكتروني', password: 'كلمة المرور',
    signIn: 'تسجيل الدخول', signUp: 'إنشاء حساب جديد', or: 'أو',
    google: 'المتابعة باستخدام Google', forgot: 'نسيت كلمة المرور؟',
    haveAccount: 'لديك حساب؟ ', newUser: 'مستخدم جديد؟ ',
    doSignIn: 'سجل دخول', doSignUp: 'أنشئ حساب',
    home: 'الرئيسية', tasks: 'مهامي', appointments: 'مواعيدي', analysis: 'تحليل الأداء',
    account: 'الحساب والباقات', settings: 'الإعدادات', speakNow: 'تحدث الآن',
    summary: (a, t) => `لديك ${a} مواعيد اليوم • ${t} مهام متبقية`,
    hint1: 'سجل فكرتك أو نتيجة زيارتك خلال 10 ثوانٍ',
    hint2: 'وسنحوّلها إلى مهمة أو موعد أو متابعة عميل',
    tapRecord: 'اضغط للتسجيل', listening: 'بيسمعك... اضغط للإيقاف',
    open: 'مفتوح', appointment: 'موعد', task: 'مهمة', title: 'العنوان',
    timePh: 'الوقت 5:30 مساءً', cancel: 'إلغاء', confirmSave: 'تأكيد وحفظ',
    writeIdea: 'اكتب فكرتك (مثال: فكرني كمان ساعة عندي متابعة)',
    searchTask: 'ابحث عن مهمة أو ملاحظة...',
    all: 'الكل', today: 'اليوم', important: 'مهم', done: 'منجز', notes: 'ملاحظات',
    noTasks: 'لا توجد مهام هنا بعد.', noAppointments: 'لا توجد مواعيد بعد.',
    tomorrow: 'بكرة', dayAfter: 'بعد بكرة', inDays: (n) => `بعد ${n} أيام`, todayWord: 'النهاردة',
    am: 'صباحًا', pm: 'مساءً',
    completionRate: 'معدل الإنجاز', apptVisit: 'موعد / زيارة',
    remainingTasks: 'مهام متبقية', completedTasks: 'مهام مكتملة', todayAppts: 'مواعيد اليوم',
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
    appLanguage: 'لغة التطبيق', appTheme: 'مظهر التطبيق',
    darkMode: 'وضع ليلي (Black & Gold)', lightMode: 'وضع نهاري (Ivory & Gold)',
    notifications: 'التنبيهات', apptNotifs: 'تنبيهات المواعيد',
    prayer: 'أوقات الصلاة والتنبيه',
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
      ['استخدام التطبيق', 'BrainBox مساعد لتنظيم مهامك ومواعيدك والتذكير بها. أنت مسؤول عن صحة البيانات التي تدخلها وعن مراجعة مواعيدك المهمة بنفسك.'],
      ['الحساب', 'حافظ على سرية بيانات دخولك، وأنت مسؤول عن أي نشاط يتم من حسابك.'],
      ['التنبيهات', 'نذكّرك قبل موعدك بـ30 دقيقة وبـ5 دقائق، وفي الموعد نفسه يظهر تنبيه بملء الشاشة بصوت. يعمل التذكير على جهازك في الموعد الذي تحدده. قد يتأثر التنبيه بإعدادات البطارية أو وضع عدم الإزعاج أو إيقاف إذن التنبيهات في جهازك.'],
      ['الخصوصية', 'نحفظ بريدك الإلكتروني ومهامك ومواعيدك في حسابك على Firebase لتشغيل التطبيق ومزامنة بياناتك. الاسم ورقم التليفون إجباري عند التسجيل وبيتحفظوا في حسابك عشان نبعت لك ملخص اليوم وعروض BrainBox على واتساب. منطقتك بتتحدد تلقائيًا من جهازك وموقعك بإذن الموقع لحساب مواقيت الصلاة على مدينتك الفعلية على الجهاز نفسه، وموقعك مش بيترفع على سيرفرنا. لو فعّلت مزامنة جهات الاتصال، الأسماء والأرقام بتتقرأ على جهازك ومن حساب جوجل بتاعك بإذنك عشان زرار الاتصال والواتساب، وأي عميل جديد أو تعديل تحفظه بيرجع يتزامن على حساب جوجل بتاعك، ومفيش حاجة بتترفع على سيرفرنا. يتحول كلامك إلى نص بخدمة التعرف الصوتي في جهازك، ولا نبيع بياناتك لأي جهة. قد تظهر إعلانات فيديو اختيارية من Google AdMob لزيادة رصيد الفويس.'],
      ['حدود المسؤولية', 'يُقدَّم التطبيق كما هو، ولا نتحمل مسؤولية أي ضرر ناتج عن فوات موعد أو خطأ في إدخال البيانات.'],
      ['تعديل الشروط', 'قد نحدّث هذه الشروط عند تطوير التطبيق، وسنطلب موافقتك من جديد عند أي تغيير جوهري.'],
    ],
    alarmNow: 'موعدك الآن', confirmAlarm: 'تأكيد', postponeAlarm: 'تأجيل', cancelAlarm: 'إلغاء',
    snoozeMinutes: (n) => `${n} دقائق`,
    reminderBefore: (n, time) => `موعدك بعد ${n} دقيقة (${time})`,
    confirmedBadge: 'مؤكد ✓',
    exactAlarm: 'التنبيه في الموعد بالظبط',
    exactAlarmOn: 'مفعّل', exactAlarmOff: 'غير مفعّل — اضغط للتفعيل',
    fullScreenAlarm: 'تنبيه بملء الشاشة وبصوت',
    fullScreenNote: 'لو التنبيه ما ظهرش بملء الشاشة، فعّل إذن التنبيهات بملء الشاشة من إعدادات التطبيق في جهازك.',
    openAppSettings: 'فتح إعدادات التطبيق',
    offlineNeedNet: 'مفيش إنترنت دلوقتي. العملية دي محتاجة نت، جرب لما الاتصال يرجع.',
    offlineSaved: 'اتحفظ على جهازك، وهيتزامن لما النت يرجع.',
    dialCode: 'كود الاتصال الدولي',
    gpsLocation: 'المنطقة تلقائيًا (GPS)',
    gpsLocationDesc: (place) => place ? `مواقيت الصلاة على ${place}` : 'مواقيت الصلاة على مدينتك الفعلية، من غير ما تختار المنطقة بنفسك.',
    gpsDenied: 'إذن الموقع مش مفعّل، فالمواقيت على المدينة الافتراضية لمنطقتك. فعّل الموقع من إعدادات جهازك أو اختار مدينتك يدويًا من إعدادات الصلاة.',
    gpsBusy: 'بنتعرف على منطقتك...',
    manualArea: 'المنطقة يدويًا',
    manualAreaDesc: 'لو الأوتوماتيك ما اتظبطش، اختار مدينتك بنفسك.',
    manualAreaCurrent: (place) => `المنطقة اليدوية: ${place}`,
    todayPrayerTimes: 'مواقيت الصلاة النهاردة',
    phone: 'رقم التليفون *',
    phonePh: '01xxxxxxxxx',
    phoneDesc: 'هيوصل على الرقم ده ملخص اليوم وعروض BrainBox على واتساب، وتقدر تغيّره من حسابك.',
    phoneSaved: 'اتحفظ رقمك، شكرًا!',
    phoneInvalid: 'اكتب رقم تليفون صحيح (أرقام بس، وممكن تبدأ بـ +).',
    savePhone: 'حفظ الرقم',
    fullName: 'الاسم *',
    fullNamePh: 'اكتب اسمك',
    namePhoneRequired: 'الاسم ورقم التليفون إجباري عشان تكمل الدخول، وهيتحفظوا في حسابك عشان ملخص اليوم وعروض BrainBox على واتساب.',
    namePhoneMissing: 'اكتب اسمك ورقم تليفون صحيح الأول عشان تكمل.',
    completeProfileTitle: 'كمّل بياناتك',
    completeProfileDesc: 'الاسم ورقم التليفون إجباري عشان تستخدم BrainBox، وهيتحفظوا في حسابك.',
    saveAndContinue: 'حفظ ومتابعة',
    followUp: 'متابعة', followUpTitle: 'متابعة العميل',
    followUpFor: (name) => `تعمل متابعة لـ«${name}» إمتى؟`,
    followUpTomorrow: 'بكرة', followUpWeek: 'بعد أسبوع', followUpCustom: 'تاريخ تاني',
    followUpDatePh: 'التاريخ: 10/1 أو 2027-01-10', followUpTimePh: 'الوقت 5:30 مساءً',
    followUpSave: 'سجّل المتابعة', followUpSkip: 'مش دلوقتي',
    followUpSaved: (when) => `اتسجلت المتابعة ${when} ✓`,
    followUpBadDate: 'اكتب تاريخ صحيح زي 10/1.',
    callBtn: 'اتصال', whatsappBtn: 'واتساب',
    chooseContact: 'اختار العميل',
    contactsTitle: 'مزامنة أرقام الهاتف',
    contactsEnable: 'تفعيل مزامنة جهات الاتصال',
    contactsRefresh: 'تحديث جهات الاتصال',
    contactsOn: (n) => `المزامنة شغالة • ${n} جهة اتصال على الجهاز`,
    contactsOff: 'المزامنة مش مفعّلة',
    contactsDenied: 'الإذن اترفض. تقدر تفعّله من إعدادات التطبيق في جهازك.',
    googleContactsEnable: 'مزامنة جهات اتصال جوجل (الجيميل)',
    googleContactsRefresh: 'تحديث جهات اتصال جوجل',
    googleContactsOn: (n) => `جهات اتصال جوجل شغالة • ${n} جهة اتصال`,
    googleContactsOff: 'جهات اتصال جوجل مش مفعّلة',
    googleContactsFailed: 'مزامنة جوجل ما كملتش، حاول تاني.',
    googleContactsApiOff: 'خدمة جهات اتصال جوجل (People API) لسه مش مفعّلة على مشروع التطبيق. فعّلها من Google Cloud Console وحاول تاني.',
    googleContactsBusy: 'بنزامن جهات اتصال جوجل...',
    saveContactTitle: 'حفظ عميل على جوجل',
    contactNamePh: 'اسم العميل',
    contactPhonePh: 'رقم العميل',
    saveContactBtn: 'حفظ / تعديل على حساب جوجل',
    saveContactNeedSync: 'فعّل مزامنة جهات اتصال جوجل الأول عشان تحفظ عليها.',
    saveContactInvalid: 'اكتب اسم العميل ورقم صحيح.',
    saveContactDone: 'اتحفظ العميل واتزامن على حساب جوجل ✓',
    saveContactFailed: 'الحفظ على جوجل ما كملش، حاول تاني.',
    dailySummary: 'ملخص اليوم',
    dailySummaryDesc: 'إشعار كل يوم 8 الصبح بمواعيد ومهام اليوم.',
    backupTitle: 'حفظ نسخة احتياطية على Google Drive',
    backupBtn: 'ابعت نسخة احتياطية على إيميلي',
    backupNoEmail: 'مفيش إيميل مسجل للحساب ده.',
    backupFailed: 'مش قادرين نفتح تطبيق الإيميل على جهازك.',
    driveBackupBtn: 'احفظ نسخة احتياطية على Google Drive',
    driveBackupBusy: 'بنحفظ النسخة على Google Drive...',
    driveBackupDone: (name) => `اتحفظت النسخة على Google Drive باسم ${name} ✓`,
    driveBackupFailed: 'الحفظ على Google Drive ما كملش، حاول تاني.',
    driveBackupApiOff: 'خدمة Google Drive API لسه مش مفعّلة على مشروع التطبيق. فعّلها من Google Cloud Console وحاول تاني.',
    weeklyTitle: 'إحصائيات الأسبوع',
    weeklyConfirmed: 'مواعيد اتأكدت',
    weeklyFollowUps: 'متابعات',
    weeklyTasksDone: 'مهام خلصت',
    weeklyUpcoming: 'مواعيد جاية (7 أيام)',
    weeklyApptsPerDay: 'المواعيد كل يوم',
    weekDays: ['السبت', 'الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة'],
  },
  en: {
    slogan: 'Speak, and we will remind you',
    daySlogan: 'Your day.. under control',
    setupTitle: 'App Setup',
    setupSub: 'Choose your options and get started.',
    micPerm: 'Microphone', micPermDesc: 'Required to record your tasks and appointments by voice.',
    prayerAlertsLabel: 'Prayer time alerts',
    prayerLeadLabel: 'Alert before the prayer by',
    prayerLeadAtTime: 'On time',
    prayerLeadMinutes: (n) => `${n} min`,
    prayerEachLabel: 'Alert for each prayer',
    adhanTitle: 'It is time for the adhan',
    adhanNow: 'It is time for the adhan',
    adhanInMinutes: (n) => `Adhan in ${n} minutes`,
    closeAlarm: 'Close',
    requiredPerms: 'Essential permissions',
    notifPerm: 'Notifications', notifPermDesc: 'So appointment reminders can reach you.',
    exactPermDesc: 'So reminders fire exactly on time.',
    fullScreenPermDesc: 'So the alarm appears full-screen with sound at the appointment time.',
    backgroundPerm: 'Run in background', backgroundPermDesc: 'Exempt the app from battery optimization so reminders are not delayed.',
    permGranted: 'Enabled ✓', permTapEnable: 'Tap to enable',
    setupStart: 'Start using BrainBox',
    bgStatus: 'Background & full-screen reminders',
    bgStatusNote: 'These are essential reminder settings, configured during first setup.',
    loginSub: 'Your voice assistant for tasks and appointments',
    email: 'Email', password: 'Password',
    signIn: 'Sign In', signUp: 'Create New Account', or: 'or',
    google: 'Continue with Google', forgot: 'Forgot password?',
    haveAccount: 'Already have an account? ', newUser: 'New user? ',
    doSignIn: 'Sign in', doSignUp: 'Create account',
    home: 'Home', tasks: 'My Tasks', appointments: 'Appointments', analysis: 'Performance',
    account: 'Account & Plans', settings: 'Settings', speakNow: 'Speak Now',
    summary: (a, t) => `You have ${a} appointments today • ${t} tasks remaining`,
    hint1: 'Record your idea or visit result in 10 seconds',
    hint2: 'We will turn it into a task, appointment, or client follow-up',
    tapRecord: 'Tap to record', listening: 'Listening... tap to stop',
    open: 'Open', appointment: 'Appointment', task: 'Task', title: 'Title',
    timePh: 'Time 5:30 PM', cancel: 'Cancel', confirmSave: 'Confirm & Save',
    writeIdea: 'Write your idea (e.g. remind me in an hour, I have a follow-up)',
    searchTask: 'Search for a task or note...',
    all: 'All', today: 'Today', important: 'Important', done: 'Done', notes: 'Notes',
    noTasks: 'No tasks here yet.', noAppointments: 'No appointments yet.',
    tomorrow: 'Tomorrow', dayAfter: 'Day after tomorrow', inDays: (n) => `In ${n} days`, todayWord: 'Today',
    am: 'AM', pm: 'PM',
    completionRate: 'Completion rate', apptVisit: 'Appointments / visits',
    remainingTasks: 'Remaining tasks', completedTasks: 'Completed tasks', todayAppts: "Today's appointments",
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
    appLanguage: 'App language', appTheme: 'App theme',
    darkMode: 'Dark mode (Black & Gold)', lightMode: 'Light mode (Ivory & Gold)',
    notifications: 'Notifications', apptNotifs: 'Appointment notifications',
    prayer: 'Prayer times & alerts',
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
      ['Using the app', 'BrainBox helps you organize tasks and appointments and reminds you about them. You are responsible for the accuracy of your data and for double-checking important appointments yourself.'],
      ['Your account', 'Keep your sign-in details private. You are responsible for any activity under your account.'],
      ['Reminders', 'We remind you 30 and 5 minutes before your appointment, with a full-screen sound alarm at the appointment time. Reminders fire on your device at the time you set. Battery settings, Do Not Disturb, or disabled notification permissions on your device may affect them.'],
      ['Privacy', 'We store your email, tasks, and appointments in your Firebase account to run the app and sync your data. Your name and phone number are required at sign-up and saved to your account so we can send your daily summary and BrainBox offers on WhatsApp. Your area is detected automatically from your device and, with location permission, your GPS position to calculate prayer times for your actual city locally; your location is never uploaded to our server. If you enable contacts sync, names and numbers are read on your device and from your Google account with your permission for the call/WhatsApp buttons, and any new or edited client you save syncs back to your Google account; nothing is uploaded to our server. Speech is converted to text by your device speech service. We never sell your data. Optional Google AdMob rewarded videos may be shown to top up voice credits.'],
      ['Liability', 'The app is provided as is. We are not liable for damages resulting from a missed appointment or incorrect data entry.'],
      ['Changes', 'We may update these terms as the app evolves, and we will ask for your agreement again after any material change.'],
    ],
    alarmNow: 'Your appointment is now', confirmAlarm: 'Confirm', postponeAlarm: 'Postpone', cancelAlarm: 'Cancel',
    snoozeMinutes: (n) => `${n} min`,
    reminderBefore: (n, time) => `Your appointment is in ${n} minutes (${time})`,
    confirmedBadge: 'Confirmed ✓',
    exactAlarm: 'Reminders exactly on time',
    exactAlarmOn: 'Enabled', exactAlarmOff: 'Not enabled — tap to enable',
    fullScreenAlarm: 'Full-screen reminder with sound',
    fullScreenNote: 'If a reminder does not appear full-screen, enable the full-screen notifications permission in your device app settings.',
    openAppSettings: 'Open app settings',
    offlineNeedNet: 'No internet right now. This needs a connection — try again when you are back online.',
    offlineSaved: 'Saved on your device; it will sync when you reconnect.',
    dialCode: 'International dialing code',
    gpsLocation: 'Area automatically (GPS)',
    gpsLocationDesc: (place) => place ? `Prayer times for ${place}` : 'Prayer times for your actual city, without choosing the area yourself.',
    gpsDenied: 'Location permission is off, so times use the default city for your area. Enable location in your device settings or pick your city manually in prayer settings.',
    gpsBusy: 'Detecting your area...',
    manualArea: 'Area manually',
    manualAreaDesc: 'If automatic detection does not settle, pick your city yourself.',
    manualAreaCurrent: (place) => `Manual area: ${place}`,
    todayPrayerTimes: "Today's prayer times",
    phone: 'Phone number *',
    phonePh: '01xxxxxxxxx',
    phoneDesc: 'Your daily summary and BrainBox offers will reach this number on WhatsApp. You can change it from your account.',
    phoneSaved: 'Your number was saved, thank you!',
    phoneInvalid: 'Enter a valid phone number (digits only, may start with +).',
    savePhone: 'Save number',
    fullName: 'Name *',
    fullNamePh: 'Enter your name',
    namePhoneRequired: 'Your name and phone number are required to sign in; they are saved to your account for your daily summary and BrainBox offers on WhatsApp.',
    namePhoneMissing: 'Enter your name and a valid phone number first to continue.',
    completeProfileTitle: 'Complete your details',
    completeProfileDesc: 'Your name and phone number are required to use BrainBox and are saved to your account.',
    saveAndContinue: 'Save and continue',
    followUp: 'Follow-up', followUpTitle: 'Client follow-up',
    followUpFor: (name) => `When should we follow up with "${name}"?`,
    followUpTomorrow: 'Tomorrow', followUpWeek: 'In a week', followUpCustom: 'Another date',
    followUpDatePh: 'Date: 10/1 or 2027-01-10', followUpTimePh: 'Time 5:30 PM',
    followUpSave: 'Save follow-up', followUpSkip: 'Not now',
    followUpSaved: (when) => `Follow-up saved for ${when} ✓`,
    followUpBadDate: 'Enter a valid date like 10/1.',
    callBtn: 'Call', whatsappBtn: 'WhatsApp',
    chooseContact: 'Choose the client',
    contactsTitle: 'Phone contacts sync',
    contactsEnable: 'Enable contacts sync',
    contactsRefresh: 'Refresh contacts',
    contactsOn: (n) => `Sync is on • ${n} contacts on this device`,
    contactsOff: 'Sync is off',
    contactsDenied: 'Permission was denied. You can enable it in your device app settings.',
    googleContactsEnable: 'Sync Google (Gmail) contacts',
    googleContactsRefresh: 'Refresh Google contacts',
    googleContactsOn: (n) => `Google contacts on • ${n} contacts`,
    googleContactsOff: 'Google contacts are off',
    googleContactsFailed: 'Google sync did not finish, try again.',
    googleContactsApiOff: 'The Google People API is not enabled yet for this app project. Enable it in Google Cloud Console and try again.',
    googleContactsBusy: 'Syncing Google contacts...',
    saveContactTitle: 'Save a client to Google',
    contactNamePh: 'Client name',
    contactPhonePh: 'Client number',
    saveContactBtn: 'Save / edit on Google account',
    saveContactNeedSync: 'Enable Google contacts sync first so we can save to it.',
    saveContactInvalid: 'Enter the client name and a valid number.',
    saveContactDone: 'Client saved and synced to your Google account ✓',
    saveContactFailed: 'Saving to Google did not finish, try again.',
    dailySummary: 'Daily summary',
    dailySummaryDesc: "A notification every day at 8 AM with today's appointments and tasks.",
    backupTitle: 'Save a backup to Google Drive',
    backupBtn: 'Send a backup to my email',
    backupNoEmail: 'No email is registered for this account.',
    backupFailed: 'We could not open an email app on your device.',
    driveBackupBtn: 'Save a backup to Google Drive',
    driveBackupBusy: 'Saving the backup to Google Drive...',
    driveBackupDone: (name) => `Backup saved to Google Drive as ${name} ✓`,
    driveBackupFailed: 'Saving to Google Drive did not finish, try again.',
    driveBackupApiOff: 'The Google Drive API is not enabled yet for this app project. Enable it in Google Cloud Console and try again.',
    weeklyTitle: 'Weekly statistics',
    weeklyConfirmed: 'Confirmed appointments',
    weeklyFollowUps: 'Follow-ups',
    weeklyTasksDone: 'Tasks completed',
    weeklyUpcoming: 'Upcoming (7 days)',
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
  // Name + phone are mandatory on the sign-in page, before Google/email
  // sign-in completes; they are saved to the account profile.
  const [loginName, setLoginName] = useState('');
  const [loginPhone, setLoginPhone] = useState('');
  const [profileName, setProfileName] = useState('');
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [isDark, setIsDark] = useState(true);
  const [activeTab, setActiveTab] = useState('home');
  const [showDrawer, setShowDrawer] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [taskSearch, setTaskSearch] = useState('');
  const [taskFilter, setTaskFilter] = useState('all');
  const [language, setLanguage] = useState('ar');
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
    AsyncStorage.getItem('brainbox-setup-v2')
      .then((v) => setSetupDone(Boolean(v)))
      .catch(() => setSetupDone(false));
    AsyncStorage.getItem('brainbox-theme').then((v) => { if (v) setIsDark(v === 'dark'); }).catch(() => {});
    AsyncStorage.getItem('brainbox-prayer-alerts').then((v) => { if (v) setPrayerAlerts(v === '1'); }).catch(() => {});
    AsyncStorage.getItem('brainbox-prayer-settings').then((v) => {
      if (v) { try { setPrayerSettings(normalizePrayerSettings(JSON.parse(v))); } catch (e) {} }
    }).catch(() => {});
    AsyncStorage.getItem('brainbox-country').then((v) => {
      setCountryCode(v && COUNTRIES.some((c) => c.code === v) ? v : detectCountryCode());
    }).catch(() => setCountryCode(detectCountryCode()));
    AsyncStorage.multiGet(['brainbox-dial-country', 'brainbox-country']).then((pairs) => {
      const v = (pairs[0] && pairs[0][1]) || (pairs[1] && pairs[1][1]);
      if (v && COUNTRIES.some((c) => c.code === v)) setDialCountryCode(v);
    }).catch(() => {});
    AsyncStorage.getItem('brainbox-prayer-gps').then((v) => { if (v) setGpsEnabled(v === '1'); }).catch(() => {});
    AsyncStorage.getItem('brainbox-prayer-location').then((v) => {
      if (v) { try { const loc = JSON.parse(v); if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) setPrayerLocation(loc); } catch (e) {} }
    }).catch(() => {});
    AsyncStorage.getItem('brainbox-phone').then((v) => { if (v) { setPhoneInput(v); setLoginPhone(v); } }).catch(() => {});
    AsyncStorage.getItem('brainbox-name').then((v) => { if (v) setLoginName(v); }).catch(() => {});
    AsyncStorage.getItem('brainbox-daily-summary').then((v) => { if (v) setDailySummary(v === '1'); }).catch(() => {});
  }, []);
  const [prayerAlerts, setPrayerAlerts] = useState(true);
  const [prayerSettings, setPrayerSettings] = useState(DEFAULT_PRAYER_SETTINGS);
  // Internal only, never shown as an option: the country (and with it the
  // prayer calculation method) follows the GPS area or the manual city.
  const [countryCode, setCountryCode] = useState(() => detectCountryCode());
  // Phone dialing code is separate from prayer location: picking it on
  // the sign-in screen must not move the prayer area or stop GPS.
  const [dialCountryCode, setDialCountryCode] = useState(() => detectCountryCode());
  const [showDialCodePicker, setShowDialCodePicker] = useState(false);
  // Prayer area by GPS: automatic by default, no question or extra step
  // for the user. Coordinates/city stay on the device; without location
  // permission the default city for the detected area is used instead.
  const [gpsEnabled, setGpsEnabled] = useState(true);
  const [prayerLocation, setPrayerLocation] = useState(null); // {lat,lng,city,region,countryCode,updatedAt}
  const [gpsBusy, setGpsBusy] = useState(false);
  const [gpsNotice, setGpsNotice] = useState('');
  const gpsRefreshRef = useRef(0);
  const [showManualAreaPicker, setShowManualAreaPicker] = useState(false);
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
  const [newContactName, setNewContactName] = useState('');
  const [newContactPhone, setNewContactPhone] = useState('');
  const [contactsSync, setContactsSync] = useState(false);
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
  const [setupDone, setSetupDone] = useState(null); // null = loading
  const [permStatus, setPermStatus] = useState({ mic: false, notif: false, exact: true, battery: true, fullScreen: false });
  const mandatoryAutoRequestedRef = useRef(false);
  const welcomeBar = useRef(new Animated.Value(0)).current;
  const [activeAlarm, setActiveAlarm] = useState(null);
  const [showSnoozeOptions, setShowSnoozeOptions] = useState(false);
  const [exactAlarmEnabled, setExactAlarmEnabled] = useState(true);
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
        await ensureAdhanChannel();
        await ensureReminderChannel();
        const settings = await notifee.getNotificationSettings();
        if (settings && settings.android) {
          setExactAlarmEnabled(settings.android.alarm === AndroidNotificationSetting.ENABLED);
        }
      } catch (e) {}
    })();
    const unsub = onAuthStateChanged(auth, (u) => {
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
      if (!alarm || (!alarm.title && !alarm.prayerName)) return;
      setShowWelcome(false);
      setShowSnoozeOptions(false);
      setActiveAlarm(alarm);
    };
    const showFrom = (notification) => {
      if (!notification || !notification.data
        || (notification.data.type !== 'alarm' && notification.data.type !== 'adhan')) return;
      showAlarm({
        id: notification.id,
        type: notification.data.type,
        appointmentId: notification.data.appointmentId || '',
        title: notification.data.title || notification.title || '',
        body: notification.data.body || notification.body || '',
        prayerKey: notification.data.prayerKey || '',
        prayerName: notification.data.prayerName || '',
        prayerTime: Number(notification.data.prayerTime) || Number(notification.data.time) || Date.now(),
        leadMinutes: Number(notification.data.leadMinutes) || 0,
        time: Number(notification.data.time) || Date.now(),
      });
    };
    const checkPending = async () => {
      try {
        const raw = await AsyncStorage.getItem(PENDING_ALARM_KEY);
        if (raw) {
          const pending = JSON.parse(raw);
          // Only resurrect a recent alarm (fired within the last 30 min).
          if (pending && Date.now() - (pending.savedAt || pending.time || 0) < 30 * 60000) {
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
          .filter((n) => n && n.data && (n.data.type === 'alarm' || n.data.type === 'adhan'))
          .sort((a, b) => (Number(b.data.time) || 0) - (Number(a.data.time) || 0));
        if (alarms.length) showFrom(alarms[0]);
      } catch (e) {}
    };
    notifee.getInitialNotification().then((initial) => {
      if (initial && initial.notification && initial.notification.data && (initial.notification.data.type === 'alarm' || initial.notification.data.type === 'adhan')) {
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

  // Alarm sound + vibration while the alarm screen is up. Appointment
  // alarms ring the bell on loop (auto-silence 2 min); the adhan screen
  // plays the bundled adhan recording once (assets/adhan.mp3) instead of
  // the bell, and confirm/close stops it immediately (see closeAlarm).
  // NOTE: assets/adhan.mp3 is currently a placeholder (the bell) until the
  // real Sheikh Abdul Basit adhan recording is dropped in at that path.
  useEffect(() => {
    if (!activeAlarm) return undefined;
    const isAdhan = activeAlarm.type === 'adhan';
    let cancelled = false;
    if (isAdhan) Vibration.vibrate([0, 600, 400, 600]);
    else Vibration.vibrate([0, 600, 400, 600, 400], true);
    (async () => {
      try {
        await Audio.setAudioModeAsync({
          playsInSilentModeIOS: true,
          shouldDuckAndroid: false,
          playThroughEarpieceAndroid: false,
          staysActiveInBackground: true,
        });
        // The adhan notification itself starts the recording via its
        // channel; cancel it now so the in-app playback below is the only
        // copy playing (no doubled/echoing adhan), and so confirm/close
        // fully silences it.
        if (isAdhan && activeAlarm.id) {
          await notifee.cancelNotification(activeAlarm.id).catch(() => {});
        }
        if (cancelled) return;
        const { sound } = await Audio.Sound.createAsync(
          isAdhan ? require('./assets/adhan.mp3') : require('./assets/alarm.wav'),
          { isLooping: !isAdhan, volume: 1.0, shouldPlay: true }
        );
        if (cancelled) { sound.unloadAsync().catch(() => {}); return; }
        alarmSoundRef.current = sound;
        if (isAdhan) {
          sound.setOnPlaybackStatusUpdate((status) => {
            if (status && status.didJustFinish) {
              Vibration.cancel();
              sound.unloadAsync().catch(() => {});
              if (alarmSoundRef.current === sound) alarmSoundRef.current = null;
            }
          });
        }
      } catch (e) {}
    })();
    const silence = setTimeout(() => {
      Vibration.cancel();
      if (alarmSoundRef.current) alarmSoundRef.current.stopAsync().catch(() => {});
    }, isAdhan ? 600000 : 120000);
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
    // Stop the bell/adhan right away on confirm, snooze, or close.
    Vibration.cancel();
    if (alarmSoundRef.current) {
      const sound = alarmSoundRef.current;
      alarmSoundRef.current = null;
      sound.stopAsync().catch(() => {});
      sound.unloadAsync().catch(() => {});
    }
    await AsyncStorage.removeItem(PENDING_ALARM_KEY).catch(() => {});
    if (activeAlarm && activeAlarm.id) {
      await notifee.cancelNotification(activeAlarm.id).catch(() => {});
    }
    setShowSnoozeOptions(false);
    setActiveAlarm(null);
  };

  // تأكيد: close the alarm and mark the appointment confirmed.
  const confirmAlarm = async () => {
    if (activeAlarm && activeAlarm.type === 'adhan') { await closeAlarm(); return; }
    const confirmedTitle = activeAlarm ? activeAlarm.title : '';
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
    await scheduleAlarmNotification({
      title: `⏰ ${activeAlarm.title}`,
      body: t.notifBody(formatTime12(d, language)),
      timestamp: when,
      data: { title: activeAlarm.title, appointmentId: activeAlarm.appointmentId || '' },
    }).catch(() => {});
    await closeAlarm();
  };

  // إلغاء: close without confirming.
  const cancelAlarm = async () => { await closeAlarm(); };

  const changeTheme = (dark) => {
    setIsDark(dark);
    AsyncStorage.setItem('brainbox-theme', dark ? 'dark' : 'light').catch(() => {});
  };
  const changePrayerAlerts = (on) => {
    setPrayerAlerts(on);
    AsyncStorage.setItem('brainbox-prayer-alerts', on ? '1' : '0').catch(() => {});
  };
  const changePrayerSettings = (next) => {
    const normalized = normalizePrayerSettings(next);
    setPrayerSettings(normalized);
    AsyncStorage.setItem('brainbox-prayer-settings', JSON.stringify(normalized)).catch(() => {});
  };
  const changeDialCountry = (code) => {
    // Sign-in phone dialing code only; prayer country/area are untouched.
    setDialCountryCode(code);
    setShowDialCodePicker(false);
    AsyncStorage.setItem('brainbox-dial-country', code).catch(() => {});
  };
  // Detect the prayer area from GPS automatically: no in-app question,
  // no region picker, no extra step. Only the system location dialog
  // can appear (Android/iOS require it); if it is denied we silently
  // fall back to the default city for the detected area. The city is
  // shown, and coordinates never leave the device.
  const refreshPrayerLocation = async (askPermission) => {
    try {
      let perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted' && askPermission) {
        perm = await Location.requestForegroundPermissionsAsync();
      }
      if (perm.status !== 'granted') {
        setGpsNotice(t.gpsDenied);
        return null;
      }
      setGpsBusy(true);
      let pos = await Location.getLastKnownPositionAsync().catch(() => null);
      if (!pos || Date.now() - (pos.timestamp || 0) > 3600000) {
        pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      }
      const lat = pos && pos.coords && pos.coords.latitude;
      const lng = pos && pos.coords && pos.coords.longitude;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      let city = ''; let region = ''; let iso = '';
      try {
        const places = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
        const place = places && places[0];
        if (place) {
          city = place.city || place.subregion || place.district || '';
          region = place.region || '';
          iso = String(place.isoCountryCode || '').toUpperCase();
        }
      } catch (e) {}
      const loc = { lat, lng, city, region, countryCode: iso, updatedAt: Date.now() };
      setPrayerLocation(loc);
      setGpsNotice('');
      AsyncStorage.setItem('brainbox-prayer-location', JSON.stringify(loc)).catch(() => {});
      if (iso && COUNTRIES.some((c) => c.code === iso)) {
        setCountryCode(iso);
        AsyncStorage.setItem('brainbox-country', iso).catch(() => {});
      }
      return loc;
    } catch (e) {
      return null;
    } finally {
      setGpsBusy(false);
    }
  };
  const changeGpsEnabled = (on) => {
    setGpsEnabled(on);
    AsyncStorage.setItem('brainbox-prayer-gps', on ? '1' : '0').catch(() => {});
    if (on) {
      refreshPrayerLocation(true).catch(() => {});
    } else {
      setGpsNotice('');
      if (!(prayerLocation && prayerLocation.manual)) {
        setPrayerLocation(null);
        AsyncStorage.removeItem('brainbox-prayer-location').catch(() => {});
      }
    }
  };
  // Manual area fallback inside prayer settings: automatic GPS is the
  // default; this is only there if automatic detection does not settle.
  // The manual city's country sets the calculation method internally.
  const changeManualArea = (city) => {
    const loc = {
      lat: city.lat, lng: city.lng,
      city: language === 'en' ? city.nameEn : city.nameAr,
      region: '', countryCode: city.countryCode, manual: true, updatedAt: Date.now(),
    };
    setPrayerLocation(loc);
    setGpsEnabled(false);
    setGpsNotice('');
    setShowManualAreaPicker(false);
    if (city.countryCode) {
      setCountryCode(city.countryCode);
      AsyncStorage.setItem('brainbox-country', city.countryCode).catch(() => {});
    }
    AsyncStorage.setItem('brainbox-prayer-gps', '0').catch(() => {});
    AsyncStorage.setItem('brainbox-prayer-location', JSON.stringify(loc)).catch(() => {});
  };
  // Automatic area: on launch and on return to foreground (throttled),
  // refresh silently if permission is already granted; ask the system
  // dialog once automatically when prayer alerts are on and we have no
  // location yet, so the user never has to pick a region.
  useEffect(() => {
    if (!gpsEnabled || !prayerAlerts) return undefined;
    const run = () => {
      const now = Date.now();
      if (now - gpsRefreshRef.current < 3600000 && prayerLocation) return;
      gpsRefreshRef.current = now;
      refreshPrayerLocation(!prayerLocation).catch(() => {});
    };
    run();
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') run(); });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gpsEnabled, prayerAlerts]);
  // Real adhan alerts: (re)schedule a rolling 60-day horizon of prayers on
  // launch, whenever the toggle/area/language changes, and on every
  // return to foreground (so a new day is always covered).
  const prayerPlaceLabel = (() => {
    const c = countryByCode(countryCode);
    if ((gpsEnabled || (prayerLocation && prayerLocation.manual)) && prayerLocation && (prayerLocation.city || prayerLocation.region)) {
      const place = prayerLocation.city || prayerLocation.region;
      return language === 'en' ? `${place}, ${c.nameEn}` : `${place}، ${c.nameAr}`;
    }
    return language === 'en' ? `${c.cityEn}, ${c.nameEn}` : `${c.cityAr}، ${c.nameAr}`;
  })();
  useEffect(() => {
    const args = {
      enabled: prayerAlerts, countryCode, lang: language, settings: prayerSettings,
      location: (gpsEnabled || (prayerLocation && prayerLocation.manual)) ? prayerLocation : null, locationLabel: prayerPlaceLabel,
    };
    rescheduleAdhan(args).catch(() => {});
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') rescheduleAdhan(args).catch(() => {});
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prayerAlerts, countryCode, language, prayerSettings, gpsEnabled, prayerLocation]);


  const changeDailySummary = (on) => {
    setDailySummary(on);
    AsyncStorage.setItem('brainbox-daily-summary', on ? '1' : '0').catch(() => {});
  };
  // Morning summary: reschedule whenever the data it summarizes changes.
  useEffect(() => {
    if (!user) return undefined;
    const run = () => rescheduleDailySummary({
      enabled: dailySummary && notifsEnabled, appointments, tasks, lang: language,
    }).catch(() => {});
    run();
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') run(); });
    return () => sub.remove();
  }, [user, dailySummary, notifsEnabled, appointments, tasks, language]);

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
  // Restore cached Google contacts on launch; if sync was enabled, try a
  // silent refresh (no prompt) so edits made elsewhere come back too.
  useEffect(() => {
    (async () => {
      try {
        const [cached, enabled, sync] = await Promise.all([
          AsyncStorage.getItem(GOOGLE_CONTACTS_CACHE_KEY),
          AsyncStorage.getItem(GOOGLE_CONTACTS_ENABLED_KEY),
          AsyncStorage.getItem('brainbox-contacts-sync'),
        ]);
        // Legacy Google-sync users migrate to the unified toggle.
        const on = sync === '1' || (sync === null && enabled === '1');
        if (!on) return;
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
  // Save a new client to the user's Google account, or edit the number of
  // an existing Google contact with the same name. Writes back via People
  // API so it syncs to Gmail/Google Contacts everywhere.
  const saveContactToGoogle = async () => {
    const name = newContactName.trim();
    const phone = newContactPhone.trim();
    if (!googleContactsOn) { setGoogleContactsNotice(t.saveContactNeedSync); return; }
    if (!name || !/^\+?[0-9\s-]{7,17}$/.test(phone)) {
      setGoogleContactsNotice(t.saveContactInvalid);
      return;
    }
    setGoogleContactsBusy(true);
    setGoogleContactsNotice(t.googleContactsBusy);
    try {
      const token = await googleAccessToken(true, [GOOGLE_CONTACTS_SCOPE]);
      const existing = googleContactsList.find(
        (c) => c.resourceName && normalizeNameForMatch(c.name) === normalizeNameForMatch(name)
      );
      let saved;
      if (existing) {
        const body = await peopleApi(
          token,
          `${existing.resourceName}:updateContact?updatePersonFields=names,phoneNumbers`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              etag: existing.etag,
              names: [{ unstructuredName: name }],
              phoneNumbers: [{ value: phone }],
            }),
          }
        );
        saved = personToContact(body) || { ...existing, name, numbers: [phone] };
      } else {
        const body = await peopleApi(token, 'people:createContact', {
          method: 'POST',
          body: JSON.stringify({
            names: [{ unstructuredName: name }],
            phoneNumbers: [{ value: phone }],
          }),
        });
        saved = personToContact(body) || {
          id: `google-${normalizeNameForMatch(name)}`, resourceName: '', etag: '',
          name, numbers: [phone], source: 'google',
        };
      }
      const next = mergeContacts(
        [],
        [saved, ...googleContactsList.filter((c) => contactKey(c) !== contactKey(saved)
          && normalizeNameForMatch(c.name) !== normalizeNameForMatch(name))]
      );
      await cacheGoogleContacts(next);
      setNewContactName('');
      setNewContactPhone('');
      setGoogleContactsNotice(t.saveContactDone);
    } catch (e) {
      setGoogleContactsNotice(
        e && e.code === statusCodes.SIGN_IN_CANCELLED ? '' : peopleErrorNotice(e) === t.googleContactsApiOff
          ? t.googleContactsApiOff : t.saveContactFailed
      );
    } finally {
      setGoogleContactsBusy(false);
    }
  };

  const openContactAction = (contact, action) => {
    const number = contact && contact.numbers && contact.numbers[0];
    if (!number) return;
    setContactPicker(null);
    if (action === 'whatsapp') {
      Linking.openURL(`https://wa.me/${intlDigits(number)}`).catch(() => {});
    } else {
      Linking.openURL(`tel:${String(number).replace(/[^0-9+]/g, '')}`).catch(() => {});
    }
  };
  const contactAction = (title, action) => {
    const matches = matchContacts(title, allContacts);
    if (!matches.length) return;
    if (matches.length === 1) openContactAction(matches[0], action);
    else setContactPicker({ matches, action });
  };
  // Card action buttons on ONE row, all exactly the same size (flex: 1,
  // same height): follow-up (appointments) + call + WhatsApp when the
  // title names a contact. Tasks get call + WhatsApp only.
  const contactButtons = (title, includeFollowUp = false) => {
    const hasContact = (contactsGranted || googleContactsOn) && allContacts.length
      && matchContacts(title, allContacts).length > 0;
    if (!includeFollowUp && !hasContact) return null;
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
        {includeFollowUp && (
          <TouchableOpacity onPress={() => openFollowUp(title)} style={chipStyle(GOLD)}>
            <Ionicons name="repeat-outline" size={15} color={GOLD} />
            <Text numberOfLines={1} style={{ color: GOLD, fontWeight: '800', fontSize: 12.5 }}>{t.followUp}</Text>
          </TouchableOpacity>
        )}
        {hasContact && chip('call', 'call-outline', t.callBtn, GOLD)}
        {hasContact && chip('whatsapp', 'logo-whatsapp', t.whatsappBtn, '#25D366')}
        {includeFollowUp && !hasContact && (
          <>
            <View style={{ flex: 1 }} />
            <View style={{ flex: 1 }} />
          </>
        )}
      </View>
    );
  };


  // One simple toggle, like prayer alerts: turning it on loads device
  // contacts and links Google contacts automatically; no explanation UI.
  const toggleContactsSync = (next) => {
    setContactsSync(next);
    AsyncStorage.setItem('brainbox-contacts-sync', next ? '1' : '0').catch(() => {});
    if (next) {
      loadContacts(true);
      syncGoogleContacts(true);
    } else {
      setContactsList([]);
      setGoogleContactsList([]);
      setGoogleContactsOn(false);
      AsyncStorage.multiRemove([GOOGLE_CONTACTS_ENABLED_KEY, GOOGLE_CONTACTS_CACHE_KEY]).catch(() => {});
    }
  };
  const contactsSyncRow = (bg, fgColor) => (
    <TouchableOpacity onPress={() => toggleContactsSync(!contactsSync)}
      style={[styles.card, styles.listCard, { backgroundColor: bg, flexDirection: rowDir }]}>
      <Ionicons name={contactsSync ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
      <Text style={{ color: fgColor, fontWeight: '700', fontSize: 15, flex: 1, textAlign: align, marginHorizontal: 10 }}>
        {t.contactsTitle}{contactsSync && allContacts.length ? ` • ${allContacts.length}` : ''}
      </Text>
    </TouchableOpacity>
  );

  // Save/edit client back to Google (Settings only, when sync is on).
  const googleContactsSection = () => (
    <View style={{ marginTop: 4, paddingHorizontal: 4 }}>
      <Text style={{ color: GOLD, fontWeight: '900', fontSize: 14, textAlign: align, marginTop: 8, marginBottom: 8 }}>
        {t.saveContactTitle}
      </Text>
      <TextInput
        value={newContactName}
        onChangeText={setNewContactName}
        placeholder={t.contactNamePh}
        placeholderTextColor={muted}
        style={[styles.input, { color: fg, textAlign: align, marginBottom: 8 }]}
      />
      <TextInput
        value={newContactPhone}
        onChangeText={setNewContactPhone}
        placeholder={t.contactPhonePh}
        placeholderTextColor={muted}
        keyboardType="phone-pad"
        style={[styles.input, { color: fg, textAlign: align, marginBottom: 8 }]}
      />
      <TouchableOpacity
        onPress={saveContactToGoogle}
        disabled={googleContactsBusy}
        style={[styles.goldBtn, { paddingVertical: 10, opacity: googleContactsBusy ? 0.6 : 1 }]}
      >
        <Text style={styles.goldBtnText}>{t.saveContactBtn}</Text>
      </TouchableOpacity>
      {!!googleContactsNotice && (
        <Text style={{
          color: googleContactsNotice === t.saveContactDone ? '#10B981' : '#EF4444',
          fontWeight: '700', fontSize: 13, textAlign: align, marginTop: 8,
        }}>
          {googleContactsNotice}
        </Text>
      )}
    </View>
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
    setFollowUpFor({ title: followUpTitleFor(title) });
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
      location: '', dayOffset, createdAt: serverTimestamp()
    }).catch(() => {});
    if (!isOnlineRef.current) setNotice(t.offlineSaved);
    if (notifsEnabled && trigger.getTime() > Date.now()) {
      const at = trigger.getTime();
      const nowMs = Date.now();
      for (const mins of [30, 5]) {
        const when = at - mins * 60000;
        if (when > nowMs) {
          await scheduleReminderNotification({
            title: `⏰ ${title}`,
            body: t.reminderBefore(mins, formatTime12(trigger, language)),
            timestamp: when,
            data: { title, appointmentId: apptRef.id },
          });
        }
      }
      await scheduleAlarmNotification({
        title: `⏰ ${title}`,
        body: t.notifBody(formatTime12(trigger, language)),
        timestamp: at,
        data: { title, appointmentId: apptRef.id },
      });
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
    await createAppointment(followUpFor.title, trigger);
    const whenLabel = `${trigger.getDate()}/${trigger.getMonth() + 1} • ${formatTime12(trigger, language)}`;
    setFollowUpFor(null);
    setNotice(t.followUpSaved(whenLabel));
    setActiveTab('appointments');
  };

  // The verified sign-in number is the account phone (WhatsApp daily
  // summary/offers). Legacy email/Google users can still save a number
  // manually in Account.
  const normalizePhone = (v) => String(v || '').replace(/[\s\-()]/g, '');
  const validPhone = (v) => v === '' || /^\+?[0-9]{7,15}$/.test(v);
  // Local number -> E.164 using the chosen dialing code.
  const toE164 = (v) => {
    let n = normalizePhone(v);
    if (n.startsWith('00')) n = `+${n.slice(2)}`;
    if (n.startsWith('+')) return /^\+[0-9]{7,15}$/.test(n) ? n : '';
    n = n.replace(/^0+/, '');
    const dial = DIAL_CODES[dialCountryCode] || '20';
    const full = `+${dial}${n}`;
    return /^[0-9]{6,14}$/.test(n) && /^\+[0-9]{7,15}$/.test(full) ? full : '';
  };
  const loginNameValid = loginName.trim().length >= 2;
  const loginPhoneE164 = toE164(loginPhone);
  const namePhoneValid = loginNameValid && !!loginPhoneE164;
  // Called before Google/email sign-in: stash name+phone locally so the
  // profile sync below saves them to the account right after sign-in.
  const stashNamePhone = () => {
    AsyncStorage.setItem('brainbox-name', loginName.trim()).catch(() => {});
    AsyncStorage.setItem('brainbox-phone', loginPhoneE164).catch(() => {});
    setPhoneInput(loginPhoneE164);
  };
  // Mandatory completion for accounts missing name/phone (e.g. created
  // before this rule): save both to the profile, then enter the app.
  const saveNamePhone = async () => {
    if (!namePhoneValid || !user) { setPhoneNotice(t.namePhoneMissing); return; }
    const name = loginName.trim();
    stashNamePhone();
    setProfileName(name);
    setPhone(loginPhoneE164);
    setPhoneNotice('');
    await setDoc(doc(db, 'users', user.uid),
      { displayName: name, phone: loginPhoneE164 }, { merge: true }).catch(() => {});
  };
  const savePhone = async () => {
    const value = normalizePhone(phoneInput);
    if (!validPhone(value)) { setPhoneNotice(t.phoneInvalid); return; }
    setPhoneInput(value);
    AsyncStorage.setItem('brainbox-phone', value).catch(() => {});
    if (user) {
      await setDoc(doc(db, 'users', user.uid), { phone: value }, { merge: true }).catch(() => {});
      setPhone(value);
    }
    setPhoneNotice(t.phoneSaved);
  };

  // Google Drive backup: one simple toggle. Turning it on links the
  // user's own Drive (consent once) and saves immediately; after that it
  // re-saves automatically whenever tasks/appointments change, updating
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
    tasks: tasks.map((tk) => ({ title: tk.title, completed: Boolean(tk.completed) })),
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
  }, [user, driveBackup, appointments, tasks]);

  // Essential-permission status for the first-run setup (background +
  // full-screen reminders are a basic requirement, not an option).
  const refreshPermStatus = async () => {
    const next = { mic: false, notif: false, exact: true, battery: true, fullScreen: false };
    try {
      const mic = await ExpoSpeechRecognitionModule.getPermissionsAsync();
      next.mic = Boolean(mic && mic.granted);
    } catch (e) {}
    try {
      const settings = await notifee.getNotificationSettings();
      next.notif = Boolean(settings && settings.authorizationStatus >= 1);
      if (settings && settings.android) {
        next.exact = settings.android.alarm === AndroidNotificationSetting.ENABLED;
        setExactAlarmEnabled(next.exact);
      }
    } catch (e) {}
    try {
      // battery === true means "exempt / not optimized" (good for reminders)
      next.battery = !(await notifee.isBatteryOptimizationEnabled());
    } catch (e) { next.battery = true; }
    setPermStatus((prev) => ({ ...next, fullScreen: prev.fullScreen }));
    return next;
  };

  const requestMicPerm = async () => {
    try { await ExpoSpeechRecognitionModule.requestPermissionsAsync(); } catch (e) {}
    refreshPermStatus();
  };
  const requestNotifPerm = async () => {
    try { await notifee.requestPermission(); } catch (e) {}
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      try { await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS); } catch (e) {}
    }
    refreshPermStatus();
  };
  const requestExactPerm = async () => {
    try { await notifee.openAlarmPermissionSettings(); } catch (e) {}
  };
  // Mandatory reminder system (notifications, exact alarm, full-screen,
  // background) is NOT a setup option and is never asked about: no prompts,
  // no messages, no trips to system settings, and Start never waits on it.
  // Everything that can be enabled from code is enabled silently here
  // (notification channels; USE_EXACT_ALARM / USE_FULL_SCREEN_INTENT are
  // declared in the manifest). Where Android itself requires user consent
  // (e.g. the notification dialog, battery exemption), the app simply
  // continues and scheduling falls back to the best available alternative
  // (inexact alarm) instead of stopping the user. The old setup gated
  // Start on all of these steps, and on some devices the battery/
  // full-screen steps never report as granted, so the screen hung.
  const activateReminderSystemSilently = async () => {
    try { await ensureAlarmChannel(); } catch (e) {}
    try { await ensureReminderChannel(); } catch (e) {}
    await refreshPermStatus();
  };
  const finishSetup = async () => {
    // No phone or country field here: the number is captured at sign-in,
    // and the prayer country follows the GPS area / manual city internally.
    AsyncStorage.setItem('brainbox-country', countryCode).catch(() => {});
    await AsyncStorage.setItem('brainbox-setup-v2', new Date().toISOString()).catch(() => {});
    setSetupDone(true);
    // Automatic, in the background: the system notification dialog is the
    // one consent Android forces; everything else is already declared in
    // the manifest or falls back silently. Nothing blocks the app.
    (async () => {
      const status = await refreshPermStatus();
      if (!status.notif) await requestNotifPerm();
      await activateReminderSystemSilently();
    })().catch(() => {});
  };

  // Welcome splash: logo + slogan + gold loading bar, ~2.2s on every launch.
  useEffect(() => {
    Animated.timing(welcomeBar, { toValue: 1, duration: 2000, useNativeDriver: false }).start();
    const timer = setTimeout(() => setShowWelcome(false), 2200);
    return () => clearTimeout(timer);
  }, [welcomeBar]);

  // Keep permission status fresh when returning from system settings.
  useEffect(() => {
    if (setupDone) return undefined;
    refreshPermStatus();
    if (!mandatoryAutoRequestedRef.current) {
      mandatoryAutoRequestedRef.current = true;
      // Silent activation only: channels + status, no prompts at all.
      activateReminderSystemSilently().catch(() => {});
    }
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshPermStatus();
    });
    return () => sub.remove();
  }, [setupDone]);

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
      const [cTasks, cAppts, cProfile] = await Promise.all([
        cacheLoad(user.uid, 'tasks'), cacheLoad(user.uid, 'appointments'), cacheLoad(user.uid, 'profile'),
      ]);
      if (cancelled) return;
      if (Array.isArray(cTasks)) setTasks((prev) => (prev.length ? prev : cTasks));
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
        // Name + phone entered on the sign-in page: save them to the
        // account profile if they differ from what is stored.
        Promise.all([
          AsyncStorage.getItem('brainbox-name'),
          AsyncStorage.getItem('brainbox-phone'),
        ]).then(([pendingName, pendingPhone]) => {
          const name = String(pendingName || '').trim();
          const number = String(pendingPhone || '').replace(/[\s\-()]/g, '');
          const patch = {};
          if (name.length >= 2 && name !== d.displayName) patch.displayName = name;
          if (/^\+?[0-9]{7,15}$/.test(number) && number !== d.phone) patch.phone = number;
          if (Object.keys(patch).length) {
            if (patch.displayName) setProfileName(patch.displayName);
            if (patch.phone) { setPhone(patch.phone); setPhoneInput(patch.phone); }
            setDoc(uRef, patch, { merge: true }).catch(() => {});
          }
          setProfileLoaded(true);
        }).catch(() => setProfileLoaded(true));
        cacheSave(user.uid, 'profile', {
          role: d.role || 'user', isUnlimitedVip: Boolean(d.isUnlimitedVip),
          voiceCredits: d.voiceCredits, notificationsEnabled: d.notificationsEnabled,
          vipUntil: until, phone: d.phone || '', displayName: d.displayName || '',
        });
      } else {
        setIsAdmin(owner);
        setIsVip(owner);
        Promise.all([
          AsyncStorage.getItem('brainbox-name'),
          AsyncStorage.getItem('brainbox-phone'),
        ]).then(([pendingName, pendingPhone]) => {
          const name = String(pendingName || '').trim();
          const number = String(pendingPhone || '').replace(/[\s\-()]/g, '');
          const displayName = name.length >= 2 ? name
            : (user.displayName || user.email?.split('@')[0] || 'User');
          const phoneValue = /^\+?[0-9]{7,15}$/.test(number) ? number : '';
          setProfileName(displayName);
          setPhone(phoneValue);
          if (phoneValue) setPhoneInput(phoneValue);
          setDoc(uRef, {
            email: user.email || '',
            displayName,
            role: owner ? 'admin' : 'user',
            isUnlimitedVip: owner,
            voiceCredits: FREE_TRIAL_CREDITS,
            notificationsEnabled: true,
            pendingGift: 0,
            phone: phoneValue,
            createdAt: serverTimestamp()
          }, { merge: true }).catch(() => {});
          setProfileLoaded(true);
        }).catch(() => setProfileLoaded(true));
      }
    }, onListenError);
    let unsubAll = () => {};
    if (owner) {
      unsubAll = onSnapshot(collection(db, 'users'), (s) => {
        setAllUsers(s.docs.map(d => ({ uid: d.id, ...d.data() })));
      }, onListenError);
    }
    const unsubT = onSnapshot(query(collection(db, 'tasks'), where('uid', '==', user.uid)), (s) => {
      const rows = s.docs.map(plainDoc);
      setTasks(rows);
      cacheSave(user.uid, 'tasks', rows);
    }, onListenError);
    const unsubA = onSnapshot(query(collection(db, 'appointments'), where('uid', '==', user.uid)), (s) => {
      const rows = s.docs.map(plainDoc);
      setAppointments(rows);
      cacheSave(user.uid, 'appointments', rows);
    }, onListenError);
    return () => { cancelled = true; unsubUser(); unsubAll(); unsubT(); unsubA(); };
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
    if (!namePhoneValid) { setAuthError(t.namePhoneMissing); return; }
    if (!isOnlineRef.current) { setAuthError(t.offlineNeedNet); return; }
    stashNamePhone();
    try {
      if (isSignUp) await createUserWithEmailAndPassword(auth, email.trim(), password);
      else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (e) { setAuthError(arabicAuthError(e)); }
  };

  const handleGoogle = async () => {
    setAuthError('');
    if (!namePhoneValid) { setAuthError(t.namePhoneMissing); return; }
    if (!isOnlineRef.current) { setAuthError(t.offlineNeedNet); return; }
    stashNamePhone();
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
    // Show the editable time in 12-hour form; savePreviewItem parses it back.
    if (parsed && parsed.kind === 'appointment' && parsed.time24) {
      parsed.time24 = formatTime12(parsed.time24, language);
    }
    setAiPreview(parsed);
  };

  const savePreviewItem = async () => {
    if (!aiPreview || !user) return;
    const title = (aiPreview.title || '').trim();
    if (!title) { setNotice(t.writeTitle); return; }
    if (!isVip && credits <= 0) { setNotice(t.noVoiceShort); return; }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!isVip) setDoc(doc(db, 'users', user.uid), { voiceCredits: increment(-1) }, { merge: true }).catch(() => {});
    if (aiPreview.kind === 'appointment') {
      const trigger = aiPreview.triggerDate ? new Date(aiPreview.triggerDate) : new Date(Date.now() + 3600000);
      // Accept both 24-hour (17:30) and 12-hour (5:30 مساءً / 5:30 PM) input.
      if ((aiPreview.time24 || '').trim()) {
        const { hour, minute } = parseTimeInput(aiPreview.time24, trigger.getHours());
        trigger.setHours(hour, minute, 0, 0);
      }
      // Fire exactly at the start of the displayed minute — never early.
      await createAppointment(title, trigger);
      setActiveTab('appointments');
    } else {
      const taskRef = doc(collection(db, 'tasks'));
      setDoc(taskRef, {
        uid: user.uid, title, completed: false, createdAt: serverTimestamp()
      }).catch(() => {});
      if (!isOnlineRef.current) setNotice(t.offlineSaved);
      setActiveTab('tasks');
    }
    setAiPreview(null);
    setTranscript('');
  };

  const bg = isDark ? '#050505' : '#FAF7F0';
  const winW = Dimensions.get('window').width;
  const micSize = Math.round(winW * 0.40);
  const card = isDark ? '#14110A' : '#FFFFFF';
  const fg = isDark ? '#FFFFFF' : '#1A160E';
  const muted = isDark ? '#B8AE9C' : '#6B6252';


  const isAdhanAlarm = Boolean(activeAlarm && activeAlarm.type === 'adhan');
  const alarmDate = activeAlarm
    ? new Date(isAdhanAlarm ? (activeAlarm.prayerTime || activeAlarm.time) : activeAlarm.time)
    : null;
  const alarmTimeLabel = alarmDate ? formatTime12(alarmDate, language) : '';
  const adhanPrayerName = activeAlarm
    ? (activeAlarm.prayerName
      || (activeAlarm.prayerKey
        ? PRAYER_NAMES[language === 'en' ? 'en' : 'ar'][activeAlarm.prayerKey]
        : ''))
    : '';

  // Full-screen alarm UI shown when a reminder fires.
  // Approved alarm design: logo free above a compact card sized to the
  // appointment only, three round buttons (confirm gold large, snooze,
  // cancel), on the shared app background. Fires full-screen over the
  // lock screen (fullScreenAction + showWhenLocked/turnScreenOn).
  const alarmModal = (
    <Modal visible={!!activeAlarm} animationType="fade" onRequestClose={cancelAlarm}>
      <AppBackground dark style={{ direction: dir }}>
        <View style={styles.alarmWrap}>
          <StatusBar barStyle="light-content" />
          {isAdhanAlarm ? (
            <>
              <Image source={require('./assets/logo.png')} style={styles.adhanLogo} resizeMode="contain" />
              <View style={styles.mosqueArch}>
                <MaterialCommunityIcons name="mosque" size={96} color={GOLD} />
              </View>
              <Text style={styles.adhanTitle}>{t.adhanTitle}</Text>
              <Text style={styles.adhanPrayerName}>{adhanPrayerName}</Text>
              <Text style={styles.adhanTime}>{alarmTimeLabel}</Text>
              {activeAlarm && activeAlarm.leadMinutes > 0 ? (
                <Text style={styles.alarmNow}>{t.adhanInMinutes(activeAlarm.leadMinutes)}</Text>
              ) : null}
              <View style={[styles.alarmRoundRow, { flexDirection: rowDir }]}>
                <View style={styles.alarmRoundItem}>
                  <TouchableOpacity onPress={cancelAlarm} style={[styles.alarmRoundBtn, styles.alarmRoundCancel]}>
                    <Ionicons name="close" size={30} color="#EF4444" />
                  </TouchableOpacity>
                  <Text style={[styles.alarmRoundLabel, { color: '#EF4444' }]}>{t.closeAlarm}</Text>
                </View>
                <View style={styles.alarmRoundItem}>
                  <TouchableOpacity onPress={confirmAlarm} style={styles.alarmConfirmBtn}>
                    <Ionicons name="checkmark" size={42} color="#000" />
                  </TouchableOpacity>
                  <Text style={[styles.alarmRoundLabel, { color: GOLD }]}>{t.confirmAlarm}</Text>
                </View>
              </View>
            </>
          ) : (
            <>
              <Image source={require('./assets/logo.png')} style={styles.alarmLogo} resizeMode="contain" />
              <View style={styles.alarmCard}>
                <Text style={styles.alarmTime}>{alarmTimeLabel}</Text>
                <Text style={styles.alarmTitle}>{activeAlarm ? activeAlarm.title : ''}</Text>
                <Text style={styles.alarmNow}>{t.alarmNow}</Text>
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
                    <TouchableOpacity onPress={() => setShowSnoozeOptions(true)} style={styles.alarmRoundBtn}>
                      <Ionicons name="time-outline" size={30} color={GOLD} />
                    </TouchableOpacity>
                    <Text style={styles.alarmRoundLabel}>{t.postponeAlarm}</Text>
                  </View>
                  <View style={styles.alarmRoundItem}>
                    <TouchableOpacity onPress={confirmAlarm} style={styles.alarmConfirmBtn}>
                      <Ionicons name="checkmark" size={42} color="#000" />
                    </TouchableOpacity>
                    <Text style={[styles.alarmRoundLabel, { color: GOLD }]}>{t.confirmAlarm}</Text>
                  </View>
                  <View style={styles.alarmRoundItem}>
                    <TouchableOpacity onPress={cancelAlarm} style={[styles.alarmRoundBtn, styles.alarmRoundCancel]}>
                      <Ionicons name="close" size={30} color="#EF4444" />
                    </TouchableOpacity>
                    <Text style={[styles.alarmRoundLabel, { color: '#EF4444' }]}>{t.cancelAlarm}</Text>
                  </View>
                </View>
              )}
            </>
          )}
        </View>
      </AppBackground>
    </Modal>
  );

  // Prayer settings under the prayer toggle (only when it is on): the
  // area/GPS and manual-city fallback live here, then how many minutes
  // before the prayer to alert and an on/off switch for each prayer.
  // There is no country option anywhere: the country and its calculation
  // method follow the GPS area or the manual city internally.
  const prayerOptionsSection = (bgColor, fgColor, mutedColor) => {
    if (!prayerAlerts) return null;
    const names = PRAYER_NAMES[language === 'en' ? 'en' : 'ar'];
    return (
      <>
        {gpsLocationRow(bgColor, fgColor, mutedColor)}
        {manualAreaRow(bgColor, fgColor, mutedColor)}
      <View style={[styles.card, { backgroundColor: bgColor, padding: 14, marginBottom: 10 }]}>
        <Text style={{ color: GOLD, fontWeight: '900', fontSize: 14, textAlign: align, marginBottom: 8 }}>
          {t.prayerLeadLabel}
        </Text>
        <View style={[styles.optionRow, { flexDirection: rowDir }]}>
          {PRAYER_LEAD_OPTIONS.map((mins) => (
            <TouchableOpacity key={mins}
              onPress={() => changePrayerSettings({ ...prayerSettings, leadMinutes: mins })}
              style={[styles.optionChip, { backgroundColor: bgColor },
                prayerSettings.leadMinutes === mins && styles.optionChipActive]}>
              <Text style={{ color: prayerSettings.leadMinutes === mins ? '#000' : fgColor, fontWeight: '800', fontSize: 14 }}>
                {mins === 0 ? t.prayerLeadAtTime : t.prayerLeadMinutes(mins)}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={{ color: GOLD, fontWeight: '900', fontSize: 14, textAlign: align, marginTop: 14, marginBottom: 4 }}>
          {t.prayerEachLabel}
        </Text>
        {PRAYER_KEYS.map((key) => {
          const on = prayerSettings.enabled[key] !== false;
          return (
            <TouchableOpacity key={key}
              onPress={() => changePrayerSettings({
                ...prayerSettings,
                enabled: { ...prayerSettings.enabled, [key]: !on },
              })}
              style={{ flexDirection: rowDir, alignItems: 'center', paddingVertical: 8 }}>
              <Ionicons name={on ? 'checkbox' : 'square-outline'} size={24} color={GOLD} />
              <Text style={{
                color: on ? fgColor : mutedColor, fontWeight: '800', fontSize: 15,
                flex: 1, textAlign: align, marginHorizontal: 10,
              }}>
                {names[key]}
              </Text>
              <Text style={{ color: on ? GOLD : mutedColor, fontWeight: '900', fontSize: 14 }}>
                {formatTime12(todayPrayers[key], language)}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
      </>
    );
  };

  const country = countryByCode(countryCode);
  const placeLabel = prayerPlaceLabel;
  const todayPrayers = prayerTimesFor(country, new Date(), (gpsEnabled || (prayerLocation && prayerLocation.manual)) ? prayerLocation : null);
  // GPS area row: one simple toggle like prayer alerts, no explanation
  // beyond the detected city. On by default and automatic.
  const gpsLocationRow = (bgColor, fgColor, mutedColor) => (
    <TouchableOpacity onPress={() => changeGpsEnabled(!gpsEnabled)}
      style={[styles.card, styles.listCard, { backgroundColor: bgColor, flexDirection: rowDir }]}>
      <Ionicons name={gpsEnabled ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
      <View style={{ flex: 1, marginHorizontal: 10 }}>
        <Text style={{ color: fgColor, fontWeight: '800', fontSize: 15, textAlign: align }}>{t.gpsLocation}</Text>
        <Text style={{ color: mutedColor, fontWeight: '600', fontSize: 13, lineHeight: 20, textAlign: align, marginTop: 2 }}>
          {gpsBusy ? t.gpsBusy : t.gpsLocationDesc(gpsEnabled && prayerLocation ? (prayerLocation.city || prayerLocation.region || '') : '')}
        </Text>
        {!!gpsNotice && gpsEnabled && (
          <Text style={{ color: '#EF4444', fontWeight: '600', fontSize: 12, lineHeight: 18, textAlign: align, marginTop: 2 }}>{gpsNotice}</Text>
        )}
      </View>
      <Ionicons name="location-outline" size={24} color={GOLD} />
    </TouchableOpacity>
  );
  const manualAreaRow = (bgColor, fgColor, mutedColor) => (
    <TouchableOpacity onPress={() => setShowManualAreaPicker(true)}
      style={[styles.card, styles.listCard, { backgroundColor: bgColor, flexDirection: rowDir }]}>
      <Ionicons name="map-outline" size={24} color={GOLD} />
      <View style={{ flex: 1, marginHorizontal: 10 }}>
        <Text style={{ color: fgColor, fontWeight: '800', fontSize: 15, textAlign: align }}>{t.manualArea}</Text>
        <Text style={{ color: mutedColor, fontWeight: '600', fontSize: 13, lineHeight: 20, textAlign: align, marginTop: 2 }}>
          {prayerLocation && prayerLocation.manual
            ? t.manualAreaCurrent(prayerLocation.city || '')
            : t.manualAreaDesc}
        </Text>
      </View>
    </TouchableOpacity>
  );
  // Sign-in phone dialing-code picker only (not a prayer country option).
  const dialCodePickerModal = (
    <Modal visible={showDialCodePicker} transparent animationType="slide" onRequestClose={() => setShowDialCodePicker(false)}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.card, { backgroundColor: card, width: '100%', maxHeight: '85%', padding: 18 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 }}>
            <TouchableOpacity onPress={() => setShowDialCodePicker(false)}><Ionicons name="close" size={24} color={fg} /></TouchableOpacity>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 17 }}>{t.dialCode}</Text>
          </View>
          <ScrollView>
            {COUNTRIES.map((c) => (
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


  const manualAreaPickerModal = (
    <Modal visible={showManualAreaPicker} transparent animationType="slide" onRequestClose={() => setShowManualAreaPicker(false)}>
      <View style={styles.modalBackdrop}>
        <View style={[styles.card, { backgroundColor: card, width: '100%', maxHeight: '85%', padding: 18 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 }}>
            <TouchableOpacity onPress={() => setShowManualAreaPicker(false)}><Ionicons name="close" size={24} color={fg} /></TouchableOpacity>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 17 }}>{t.manualArea}</Text>
          </View>
          <ScrollView>
            {MANUAL_CITIES.map((city) => {
              const selected = Boolean(prayerLocation && prayerLocation.manual
                && Math.abs(prayerLocation.lat - city.lat) < 0.001
                && Math.abs(prayerLocation.lng - city.lng) < 0.001);
              const c = countryByCode(city.countryCode);
              return (
                <TouchableOpacity key={`${city.countryCode}-${city.nameEn}`} onPress={() => changeManualArea(city)}
                  style={[styles.card, styles.listCard, { backgroundColor: bg, flexDirection: rowDir }]}>
                  <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} color={GOLD} />
                  <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: align, marginHorizontal: 10 }}>
                    {isRTL ? `${city.nameAr} — ${c.nameAr}` : `${city.nameEn} — ${c.nameEn}`}
                  </Text>
                </TouchableOpacity>
              );
            })}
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
          <TextInput value={followUpTimeInput} onChangeText={setFollowUpTimeInput}
            placeholder={t.followUpTimePh} placeholderTextColor="#7A7264"
            style={[styles.input, { color: fg, textAlign: align, marginTop: 12 }]} />
          <TouchableOpacity onPress={saveFollowUp} style={[styles.goldBtn, { width: '100%', marginTop: 6 }]}>
            <Text style={styles.goldBtnText}>{t.followUpSave}</Text>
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
              <TouchableOpacity key={c.id || c.name} onPress={() => openContactAction(c, contactPicker.action)}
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

  if (showWelcome || !authReady || setupDone === null) {
    return welcomeScreen;
  }

  // First run setup: 4 options only (language, theme, microphone, prayer
  // alerts). The mandatory reminder system activates silently from code,
  // is never shown as an option, never prompts, and never blocks Start.
  // No terms screen here; terms live in Settings.
  if (!setupDone) {
    const permRow = (icon, title, desc, granted, onPress) => (
      <TouchableOpacity onPress={onPress} disabled={granted}
        style={[styles.card, styles.listCard, { backgroundColor: '#14110A', flexDirection: rowDir }]}>
        <Ionicons name={icon} size={26} color={granted ? '#10B981' : GOLD} />
        <View style={{ flex: 1, marginHorizontal: 10 }}>
          <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 16, textAlign: align }}>{title}</Text>
          <Text style={{ color: '#B8AE9C', fontWeight: '600', fontSize: 13, lineHeight: 20, textAlign: align, marginTop: 2 }}>{desc}</Text>
        </View>
        <Text style={{ color: granted ? '#10B981' : GOLD, fontWeight: '900', fontSize: 13 }}>
          {granted ? t.permGranted : t.permTapEnable}
        </Text>
      </TouchableOpacity>
    );
    return (
      <AppBackground dark>
      <SafeAreaView style={[styles.container, { direction: dir }]}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 22, paddingVertical: 24 }}>
          <View style={{ alignItems: 'center', marginBottom: 8 }}>
            <Image source={require('./assets/logo.png')} style={{ width: 92, height: 92 }} resizeMode="contain" />
            <Text style={{ fontSize: 27, fontWeight: '900', marginTop: 2 }}>
              <Text style={{ color: '#FFFFFF' }}>Brain</Text>
              <Text style={{ color: GOLD }}>Box</Text>
            </Text>
            <Text style={{ color: '#FFFFFF', fontSize: 21, fontWeight: '900', textAlign: 'center', marginTop: 12 }}>
              {t.setupTitle}
            </Text>
            <Text style={{ color: '#B8AE9C', fontWeight: '600', fontSize: 14, lineHeight: 22, textAlign: 'center', marginTop: 6 }}>
              {t.setupSub}
            </Text>
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.appLanguage}</Text>
          <View style={[styles.optionRow, { flexDirection: rowDir }]}>
            {[{ id: 'ar', label: 'العربية' }, { id: 'en', label: 'English' }].map(o => (
              <TouchableOpacity key={o.id} onPress={() => changeLanguage(o.id)}
                style={[styles.optionChip, { backgroundColor: '#14110A' }, language === o.id && styles.optionChipActive]}>
                <Text style={{ color: language === o.id ? '#000' : '#FFFFFF', fontWeight: '800', fontSize: 15 }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.appTheme}</Text>
          <View style={[styles.optionRow, { flexDirection: rowDir }]}>
            <TouchableOpacity onPress={() => changeTheme(true)}
              style={[styles.optionChip, { backgroundColor: '#14110A' }, isDark && styles.optionChipActive]}>
              <Text style={{ color: isDark ? '#000' : '#FFFFFF', fontWeight: '800', fontSize: 15 }}>{t.darkMode}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => changeTheme(false)}
              style={[styles.optionChip, { backgroundColor: '#14110A' }, !isDark && styles.optionChipActive]}>
              <Text style={{ color: !isDark ? '#000' : '#FFFFFF', fontWeight: '800', fontSize: 15 }}>{t.lightMode}</Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.prayer}</Text>
          <TouchableOpacity onPress={() => changePrayerAlerts(!prayerAlerts)}
            style={[styles.card, styles.listCard, { backgroundColor: '#14110A', flexDirection: rowDir }]}>
            <Ionicons name={prayerAlerts ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
            <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 15, flex: 1, textAlign: align, marginHorizontal: 10 }}>
              {t.prayerAlertsLabel} • {placeLabel}
            </Text>
          </TouchableOpacity>
          {prayerOptionsSection('#14110A', '#FFFFFF', '#B8AE9C')}

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.micPerm}</Text>
          {permRow('mic-outline', t.micPerm, t.micPermDesc, permStatus.mic, requestMicPerm)}


          <TouchableOpacity onPress={() => changeDailySummary(!dailySummary)}
            style={[styles.card, styles.listCard, { backgroundColor: card }]}>
            <Ionicons name={dailySummary ? 'checkbox' : 'square-outline'} size={24} color={GOLD} />
            <View style={{ flex: 1, marginHorizontal: 10 }}>
              <Text style={{ color: fg, fontWeight: '800', fontSize: 15, textAlign: align }}>{t.dailySummary}</Text>
              <Text style={{ color: muted, fontWeight: '600', fontSize: 13, textAlign: align, marginTop: 2 }}>{t.dailySummaryDesc}</Text>
            </View>
          </TouchableOpacity>

          {contactsSyncRow('#14110A', '#FFFFFF')}

          <TouchableOpacity onPress={finishSetup}
            style={[styles.goldBtn, { marginTop: 16 }]}>
            <Text style={styles.goldBtnText}>{t.setupStart}</Text>
          </TouchableOpacity>
        </ScrollView>
        {alarmModal}
        {dialCodePickerModal}
        {manualAreaPickerModal}
      </SafeAreaView>
      </AppBackground>
    );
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

          <View style={styles.loginCard}>
            <Text style={[styles.fieldLabel, { textAlign: align }]}>{t.fullName}</Text>
            <View style={styles.inputRow}>
              <Ionicons name="person-outline" size={20} color={GOLD} />
              <TextInput value={loginName} onChangeText={setLoginName} placeholder={t.fullNamePh}
                placeholderTextColor="#7A7264" autoComplete="name"
                style={[styles.inputFlex, { textAlign: align }]} />
            </View>
            <Text style={[styles.fieldLabel, { textAlign: align }]}>{t.phone}</Text>
            <View style={styles.inputRow}>
              <Ionicons name="call-outline" size={20} color={GOLD} />
              <TouchableOpacity onPress={() => setShowDialCodePicker(true)}>
                <Text style={{ color: GOLD, fontWeight: '900', fontSize: 15, paddingHorizontal: 6 }}>
                  +{DIAL_CODES[dialCountryCode] || '20'}
                </Text>
              </TouchableOpacity>
              <TextInput value={loginPhone} onChangeText={setLoginPhone} placeholder={t.phonePh}
                placeholderTextColor="#7A7264" keyboardType="phone-pad" autoComplete="tel"
                style={[styles.inputFlex, { textAlign: align }]} />
            </View>
            <Text style={{ color: muted, fontWeight: '600', fontSize: 13, lineHeight: 20, textAlign: align, marginBottom: 6 }}>
              {t.namePhoneRequired}
            </Text>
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
            {!namePhoneValid && (
              <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 13, textAlign: align, marginBottom: 8 }}>
                {t.namePhoneMissing}
              </Text>
            )}
            <TouchableOpacity onPress={handleAuth} disabled={!namePhoneValid}
              style={[styles.goldBtn, { opacity: namePhoneValid ? 1 : 0.45 }]}>
              <Text style={styles.goldBtnText}>{isSignUp ? t.signUp : t.signIn}</Text>
            </TouchableOpacity>
            <View style={styles.orRow}>
              <View style={styles.orLine} /><Text style={styles.orText}>{t.or}</Text><View style={styles.orLine} />
            </View>
            <TouchableOpacity onPress={handleGoogle} disabled={!namePhoneValid}
              style={[styles.googleBtn, { opacity: namePhoneValid ? 1 : 0.45 }]}>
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
        {dialCodePickerModal}
        {manualAreaPickerModal}
      </SafeAreaView>
      </AppBackground>
    );
  }

  // Mandatory name + phone: accounts created before this rule (or missing
  // either field) must complete them before entering the app.
  if (profileLoaded && !(profileName.trim().length >= 2 && /^\+?[0-9]{7,15}$/.test(normalizePhone(phone)))) {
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
          <View style={styles.loginCard}>
            <Text style={[styles.fieldLabel, { textAlign: align, fontSize: 18 }]}>{t.completeProfileTitle}</Text>
            <Text style={{ color: muted, fontWeight: '600', fontSize: 13, lineHeight: 20, textAlign: align, marginBottom: 10 }}>
              {t.completeProfileDesc}
            </Text>
            <Text style={[styles.fieldLabel, { textAlign: align }]}>{t.fullName}</Text>
            <View style={styles.inputRow}>
              <Ionicons name="person-outline" size={20} color={GOLD} />
              <TextInput value={loginName} onChangeText={setLoginName} placeholder={t.fullNamePh}
                placeholderTextColor="#7A7264" autoComplete="name"
                style={[styles.inputFlex, { textAlign: align }]} />
            </View>
            <Text style={[styles.fieldLabel, { textAlign: align }]}>{t.phone}</Text>
            <View style={styles.inputRow}>
              <Ionicons name="call-outline" size={20} color={GOLD} />
              <TouchableOpacity onPress={() => setShowDialCodePicker(true)}>
                <Text style={{ color: GOLD, fontWeight: '900', fontSize: 15, paddingHorizontal: 6 }}>
                  +{DIAL_CODES[dialCountryCode] || '20'}
                </Text>
              </TouchableOpacity>
              <TextInput value={loginPhone} onChangeText={setLoginPhone} placeholder={t.phonePh}
                placeholderTextColor="#7A7264" keyboardType="phone-pad" autoComplete="tel"
                style={[styles.inputFlex, { textAlign: align }]} />
            </View>
            {!!phoneNotice && (
              <Text style={{ color: '#EF4444', fontWeight: '800', fontSize: 13, textAlign: align, marginBottom: 8 }}>
                {phoneNotice}
              </Text>
            )}
            <TouchableOpacity onPress={saveNamePhone} disabled={!namePhoneValid}
              style={[styles.goldBtn, { opacity: namePhoneValid ? 1 : 0.45 }]}>
              <Text style={styles.goldBtnText}>{t.saveAndContinue}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => signOut(auth).catch(() => {})} style={styles.linkBtn}>
              <Text style={{ color: muted, fontWeight: '700', fontSize: 14 }}>{t.logout}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
        {alarmModal}
        {dialCodePickerModal}
        {manualAreaPickerModal}
      </SafeAreaView>
      </AppBackground>
    );
  }

  const todayAppointments = appointments.filter(a => (a.dayOffset || 0) === 0).length;
  const remainingTasks = tasks.filter(t => !t.completed).length;
  const completedTasks = tasks.filter(t => t.completed).length;
  const completionRate = tasks.length ? Math.round((completedTasks / tasks.length) * 100) : 0;
  // Weekly statistics: current week Saturday..Friday.
  const weekStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 1) % 7)); return d; })();
  const weekEnd = new Date(weekStart.getTime() + 7 * 86400000);
  const inWeek = (date) => date >= weekStart && date < weekEnd;
  const tsDate = (ts) => (ts && typeof ts.seconds === 'number' ? new Date(ts.seconds * 1000) : null);
  const weeklyConfirmed = appointments.filter((ap) => ap.confirmed
    && inWeek(tsDate(ap.confirmedAt) || appointmentDate(ap))).length;
  const weeklyFollowUps = appointments.filter((ap) => /متابعة|follow-?up/i.test(String(ap.title || ''))
    && inWeek(appointmentDate(ap))).length;
  const weeklyTasksDone = tasks.filter((tk) => tk.completed
    && inWeek(tsDate(tk.completedAt) || tsDate(tk.createdAt) || new Date(0))).length;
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

  const filteredTasks = [...tasks]
    .sort((a, b) => ((b.createdAt && b.createdAt.seconds) || 0) - ((a.createdAt && a.createdAt.seconds) || 0))
    .filter(t => !taskSearch.trim() || String(t.title || '').includes(taskSearch.trim()))
    .filter(t => {
      if (taskFilter === 'done') return t.completed;
      if (taskFilter === 'important') return /مهم|عاجل|ضروري|important|urgent/i.test(String(t.title || ''));
      if (taskFilter === 'today') {
        const s = t.createdAt && t.createdAt.seconds;
        if (!s) return false;
        const d = new Date(s * 1000); const now = new Date();
        return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      }
      return true;
    });

  const drawerItems = [
    { id: 'tasks', label: t.tasks, icon: 'checkbox-outline' },
    { id: 'appointments', label: t.appointments, icon: 'calendar-outline' },
    { id: 'account', label: t.account, icon: 'card-outline' },
    { id: 'settings', label: t.settings, icon: 'settings-outline' },
  ];

  const screenTitle = { home: t.speakNow, tasks: t.tasks, appointments: t.appointments, analysis: t.analysis, account: t.account, settings: t.settings }[activeTab];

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
            <TouchableOpacity style={[styles.drawerItem, { flexDirection: rowDir }]} onPress={() => { setShowDrawer(false); signOut(auth); }}>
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
            <Text style={styles.summaryText}>{t.summary(todayAppointments, remainingTasks)}</Text>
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

          {aiPreview && (
            <View style={[styles.card, { backgroundColor: card, width: '100%', marginTop: 16, padding: 14 }]}>
              <Text style={{ color: GOLD, fontWeight: '900', marginBottom: 8, textAlign: align }}>
                {aiPreview.kind === 'appointment' ? `📅 ${t.appointment} ${isRTL ? (aiPreview.dateLabel || '') : ''}` : `✅ ${t.task}`}
              </Text>
              <TextInput value={aiPreview.title} onChangeText={(v) => setAiPreview({ ...aiPreview, title: v })}
                placeholder={t.title} placeholderTextColor="#7A7264"
                style={[styles.input, { color: fg, textAlign: align }]} />
              {aiPreview.kind === 'appointment' && (
                <TextInput value={aiPreview.time24} onChangeText={(v) => setAiPreview({ ...aiPreview, time24: v })}
                  placeholder={t.timePh} placeholderTextColor="#7A7264" keyboardType="numbers-and-punctuation"
                  style={[styles.input, { color: fg, textAlign: 'center' }]} />
              )}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity onPress={() => { setAiPreview(null); setTranscript(''); }}
                  style={[styles.goldBtn, { flex: 1, backgroundColor: 'rgba(239,68,68,0.13)' }]}>
                  <Text style={[styles.goldBtnText, { color: '#EF4444' }]}>{t.cancel}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={savePreviewItem} style={[styles.goldBtn, { flex: 2 }]}>
                  <Text style={styles.goldBtnText}>{t.confirmSave}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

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

      {activeTab === 'tasks' && (
        <View style={{ flex: 1, padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg, textAlign: align }]}>{t.tasks}</Text>
          <View style={[styles.quickRow, { backgroundColor: card, marginTop: 0, marginBottom: 12 }]}>
            <Ionicons name="search" size={18} color={GOLD} />
            <TextInput value={taskSearch} onChangeText={setTaskSearch}
              placeholder={t.searchTask} placeholderTextColor="#7A7264"
              style={{ flex: 1, color: fg, textAlign: align, fontSize: 15, marginHorizontal: 8 }} />
          </View>
          <View style={[styles.filterRow, { flexDirection: rowDir }]}>
            {[
              { id: 'all', label: t.all }, { id: 'today', label: t.today },
              { id: 'important', label: t.important }, { id: 'done', label: t.done },
              { id: 'notes', label: t.notes },
            ].map(f => (
              <TouchableOpacity key={f.id} onPress={() => setTaskFilter(f.id)}
                style={[styles.filterChip, taskFilter === f.id && styles.filterChipActive]}>
                <Text style={{ color: taskFilter === f.id ? '#000' : muted, fontWeight: '800', fontSize: 13 }}>{f.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <ScrollView>
            {filteredTasks.length === 0 && (
              <Text style={[styles.emptyText, { color: muted }]}>{t.noTasks}</Text>
            )}
            {filteredTasks.map(tk => (
              <View key={tk.id} style={[styles.card, { backgroundColor: card, padding: 14, marginBottom: 10 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <TouchableOpacity onPress={() => deleteDoc(doc(db, 'tasks', tk.id)).catch(() => {})}>
                    <Ionicons name="trash-outline" size={20} color="#EF4444" />
                  </TouchableOpacity>
                  <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: align, marginHorizontal: 10, fontSize: 16, textDecorationLine: tk.completed ? 'line-through' : 'none' }}>{tk.title}</Text>
                  <TouchableOpacity onPress={() => updateDoc(doc(db, 'tasks', tk.id), { completed: !tk.completed, completedAt: !tk.completed ? serverTimestamp() : null }).catch(() => {})}>
                    <Ionicons name={tk.completed ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
                  </TouchableOpacity>
                </View>
                {contactButtons(tk.title)}
              </View>
            ))}
          </ScrollView>
          <TouchableOpacity onPress={() => setActiveTab('home')} style={styles.fab}>
            <Ionicons name="add" size={28} color="#000" />
          </TouchableOpacity>
        </View>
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
                    <TouchableOpacity onPress={() => deleteDoc(doc(db, 'appointments', ap.id)).catch(() => {})}>
                      <Ionicons name="trash-outline" size={20} color="#EF4444" />
                    </TouchableOpacity>
                    <View style={{ flex: 1, alignItems: isRTL ? 'flex-end' : 'flex-start', marginHorizontal: 10 }}>
                      <Text style={{ color: fg, fontWeight: '800', fontSize: 16 }}>{ap.title}</Text>
                      <Text style={{ color: GOLD, fontWeight: '900', marginTop: 4, fontSize: 14 }}>
                        ⏰ {ap.dayOffset === 1 ? t.tomorrow : ap.dayOffset === 2 ? t.dayAfter : ap.dayOffset > 2 ? t.inDays(ap.dayOffset) : t.todayWord} {formatTime12(ap.time24 || ap.time, language)}
                        {ap.confirmed ? `  •  ${t.confirmedBadge}` : ''}
                      </Text>
                    </View>
                    <Ionicons name="notifications-outline" size={22} color={GOLD} />
                  </View>
                  {contactButtons(ap.title, true)}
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
              { label: t.remainingTasks, value: remainingTasks, icon: 'list-outline' },
              { label: t.completedTasks, value: completedTasks, icon: 'checkmark-done-outline' },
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
              { label: t.weeklyTasksDone, value: weeklyTasksDone, icon: 'checkmark-done-outline' },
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
            <Text style={{ color: fg, fontSize: 18, fontWeight: '900', textAlign: align }}>{t.phone}</Text>
            <Text style={{ color: muted, fontSize: 14, lineHeight: 22, textAlign: align, marginTop: 6 }}>{t.phoneDesc}</Text>
            <TextInput value={phoneInput} onChangeText={setPhoneInput} placeholder={t.phonePh}
              placeholderTextColor="#7A7264" keyboardType="phone-pad" autoComplete="tel"
              style={[styles.input, { color: fg, textAlign: align, marginTop: 12 }]} />
            <TouchableOpacity onPress={savePhone} style={[styles.goldBtn, { width: '100%' }]}>
              <Text style={styles.goldBtnText}>{t.savePhone}</Text>
            </TouchableOpacity>
            {!!phoneNotice && (
              <Text style={{ color: GOLD, fontSize: 14, fontWeight: '800', textAlign: align, marginTop: 10 }}>{phoneNotice}</Text>
            )}
          </View>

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

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.notifications}</Text>
          <TouchableOpacity
            onPress={() => {
              const next = !notifsEnabled;
              setNotifsEnabled(next);
              setDoc(doc(db, 'users', user.uid), { notificationsEnabled: next }, { merge: true }).catch(() => {});
            }}
            style={[styles.card, styles.listCard, { backgroundColor: card }]}>
            <Ionicons name={notifsEnabled ? 'checkbox' : 'square-outline'} size={24} color={GOLD} />
            <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: align, marginHorizontal: 10 }}>{t.apptNotifs}</Text>
          </TouchableOpacity>

          <Text style={[styles.settingsLabel, { color: GOLD, textAlign: align }]}>{t.prayer}</Text>
          <TouchableOpacity onPress={() => changePrayerAlerts(!prayerAlerts)}
            style={[styles.card, styles.listCard, { backgroundColor: card }]}>
            <Ionicons name={prayerAlerts ? 'checkbox' : 'square-outline'} size={24} color={GOLD} />
            <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: align, marginHorizontal: 10 }}>
              {t.prayerAlertsLabel} • {placeLabel}
            </Text>
          </TouchableOpacity>
          {prayerOptionsSection(card, fg, muted)}
          <View style={[styles.card, { backgroundColor: card, padding: 14, marginTop: 10 }]}>
            <Text style={{ color: GOLD, fontWeight: '900', fontSize: 14, textAlign: align, marginBottom: 8 }}>
              {t.todayPrayerTimes} • {placeLabel}
            </Text>
            {PRAYER_KEYS.map((key) => (
              <View key={key} style={{ flexDirection: rowDir, justifyContent: 'space-between', paddingVertical: 4 }}>
                <Text style={{ color: fg, fontWeight: '700', fontSize: 14 }}>
                  {PRAYER_NAMES[language === 'en' ? 'en' : 'ar'][key]}
                </Text>
                <Text style={{ color: GOLD, fontWeight: '900', fontSize: 14 }}>
                  {formatTime12(todayPrayers[key], language)}
                </Text>
              </View>
            ))}
          </View>

          <View style={[styles.card, { backgroundColor: card, padding: 14, marginTop: 18, marginBottom: 10 }]}>
            <View style={{ flexDirection: rowDir, alignItems: 'center' }}>
              <Ionicons name="expand-outline" size={26} color={GOLD} />
              <Text style={{ color: fg, fontWeight: '800', fontSize: 16, flex: 1, textAlign: align, marginHorizontal: 10 }}>{t.bgStatus}</Text>
              <Text style={{ color: exactAlarmEnabled ? '#10B981' : '#EF4444', fontWeight: '900', fontSize: 14 }}>
                {exactAlarmEnabled ? t.exactAlarmOn : t.exactAlarmOff}
              </Text>
            </View>
            <Text style={{ color: muted, fontWeight: '600', fontSize: 13, lineHeight: 21, textAlign: align, marginTop: 8 }}>
              {t.bgStatusNote}
            </Text>
            {!exactAlarmEnabled && (
              <TouchableOpacity onPress={requestExactPerm}
                style={[styles.goldBtn, { marginTop: 12, paddingVertical: 10 }]}>
                <Text style={styles.goldBtnText}>{t.openAppSettings}</Text>
              </TouchableOpacity>
            )}
          </View>

          {contactsSyncRow(card, fg)}
          {contactsSync && googleContactsSection()}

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
        {manualAreaPickerModal}
      {followUpModal}
      {contactPickerModal}

      {/* Bottom tab bar: 4 buttons */}
      <View style={styles.tabBarWrap}><View style={[styles.tabBar, { backgroundColor: '#100E09', flexDirection: rowDir }]}>
        {[
          { id: 'home', label: t.home, icon: 'home' },
          { id: 'tasks', label: t.tasks, icon: 'checkbox' },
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
  loginCard: {
    width: '100%', backgroundColor: '#100E09', borderRadius: 24, borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.4)', padding: 20,
  },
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
  adhanLogo: { width: 64, height: 64, marginBottom: 14 },
  mosqueArch: {
    alignItems: 'center', justifyContent: 'center',
    width: 190, height: 198, paddingTop: 22,
    backgroundColor: 'rgba(16,14,9,0.88)', borderWidth: 1.5,
    borderColor: 'rgba(245,184,46,0.65)',
    borderTopLeftRadius: 95, borderTopRightRadius: 95,
    borderBottomLeftRadius: 26, borderBottomRightRadius: 26,
  },
  adhanTitle: { color: GOLD, fontSize: 30, fontWeight: '900', textAlign: 'center', marginTop: 26 },
  adhanPrayerName: { color: '#FFFFFF', fontSize: 54, fontWeight: '900', textAlign: 'center', lineHeight: 68, marginTop: 2 },
  adhanTime: { color: GOLD, fontSize: 40, fontWeight: '900', textAlign: 'center', marginTop: 4 },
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

export default function Root() {
  return (
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}
