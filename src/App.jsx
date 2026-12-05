import React, { useState, useEffect, useRef } from 'react';
import {
  Mic, Square, CheckSquare, Calendar, BarChart3, Home,
  Menu, UserCheck, Plus, ChevronRight,
  X, LogOut, Crown, Send,
  Bell, BellOff, BellRing,
  Settings, Trash2, Check, Search, ClipboardCheck
} from 'lucide-react';
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup,
  signInWithRedirect, getRedirectResult, setPersistence, browserLocalPersistence,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut
} from 'firebase/auth';
import {
  getFirestore, collection, addDoc, updateDoc, deleteDoc, doc, setDoc, query, where, onSnapshot, serverTimestamp
} from 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyBHnevCzykFzsone7v1fwiPcFNTpMEk05A",
  authDomain: "brainbox-new-2cb38.firebaseapp.com",
  projectId: "brainbox-new-2cb38",
  storageBucket: "brainbox-new-2cb38.firebasestorage.app",
  messagingSenderId: "575899552046",
  appId: "1:575899552046:web:5e5b4d695d12057d3092bf",
  measurementId: "G-QZYJCRJC7K"
};

let auth = null;
let googleProvider = null;
let db = null;

try {
  const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
  auth = getAuth(app);
  setPersistence(auth, browserLocalPersistence).catch(() => {});
  googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: 'select_account' });
  db = getFirestore(app);
} catch (e) {}

const ADMIN_EMAIL = 't3lmdynk@gmail.com';

const TRANSLATIONS = {
  ar: {
    authWelcomeTitle: 'مرحباً بك في BrainBox',
    authWelcomeSub: 'مساعدك الصوتي الذكي لإدارة المهام والزيارات والمواعيد',
    continueGoogle: 'المتابعة باستخدام Google',
    orWithEmail: 'أو بالبريد الإلكتروني',
    speakNow: 'تحدث الآن',
    speakSub: 'سجّل فكرتك أو نتيجة زيارتك خلال 10 ثوانٍ\nوسأحوّلها إلى مهمة أو موعد أو متابعة عميل',
    tapToRecord: 'اضغط للتسجيل',
    stopAndAnalyze: 'إيقاف وتحليل الصوت...',
    quickInputPlaceholder: 'اكتب فكرتك (مثال: اجتماع مع أحمد 4 عصراً)...',
    listening: 'جاري الاستماع:',
    detectedAppt: 'موعد / زيارة',
    detectedTask: 'مهمة / متابعة',
    detectedNote: 'ملاحظة سريعة',
    confirmSave: 'تأكيد وحفظ',
    switchType: 'تبديل النوع',
    navHome: 'الرئيسية',
    navTasks: 'مهامي',
    navAppts: 'مواعيدي',
    navAnalytics: 'تحليل الأداء',
    tasksTitle: 'مهامي',
    filterAll: 'الكل',
    filterToday: 'اليوم',
    filterImportant: 'مهم',
    filterCompleted: 'منجز',
    filterNotes: 'ملاحظات',
    completedBadge: 'تم الإنجاز',
    addTaskBtn: 'إضافة مهمة',
    apptsTitle: 'مواعيدي',
    addApptBtn: 'إضافة موعد',
    analyticsTitle: 'تحليل الأداء',
    analyticsSub: 'إحصائيات حقيقية من سجلاتك الفعلية',
    completionRate: 'معدل الإنجاز',
    apptsCount: 'موعد / زيارة',
    remainingTasks: 'مهام متبقية',
    completedTasks: 'مهمة مكتملة',
    welcomeUser: 'أهلاً بك،',
    defaultUserName: 'مستخدم BrainBox',
    accountTitle: 'الحساب والباقات',
    settingsTitle: 'الإعدادات',
    pulseText: (appts, tasks) => `📅 لديك ${appts} مواعيد اليوم • ⏳ ${tasks} مهام متبقية`,
    prayerTimesLabel: 'أوقات الصلاة والتنبيه',
    signOutBtn: 'تسجيل خروج',
    languageLabel: 'لغة التطبيق',
    themeLabel: 'مظهر التطبيق',
    darkMode: 'ليلي (Black & Gold)',
    lightMode: 'نهاري (Ivory & Gold)',
    plansTitle: 'الحساب والباقات',
    alarmHeading: 'حان موعدك الآن!',
    alarmDismiss: 'إيقاف التنبيه',
    alarmSnooze: 'غفوة 5 دقائق',
    alarmMute: 'كتم الصوت',
    alarmUnmute: 'تشغيل الصوت',
    searchPlaceholder: 'بحث في المهام والمواعيد...',
    visitOutcomeLabel: 'نتيجة الزيارة / المتابعة:',
  },
  en: {
    authWelcomeTitle: 'Welcome to BrainBox',
    authWelcomeSub: 'Your intelligent voice secretary for tasks, visits & schedule',
    continueGoogle: 'Continue with Google',
    orWithEmail: 'Or continue with Email',
    speakNow: 'Speak Now',
    speakSub: 'Record your thought or visit outcome in 10s\nand I will turn it into a task, event, or follow-up',
    tapToRecord: 'Tap to Record',
    stopAndAnalyze: 'Stop & Analyze Voice...',
    quickInputPlaceholder: 'Type idea (e.g., Meeting with Ahmed at 4 PM)...',
    listening: 'Listening:',
    detectedAppt: 'Appointment / Visit',
    detectedTask: 'Task / Follow-up',
    detectedNote: 'Quick Note',
    confirmSave: 'Confirm & Save',
    switchType: 'Switch Type',
    navHome: 'Home',
    navTasks: 'My Tasks',
    navAppts: 'My Schedule',
    navAnalytics: 'Performance',
    tasksTitle: 'My Tasks',
    filterAll: 'All',
    filterToday: 'Today',
    filterImportant: 'Important',
    filterCompleted: 'Done',
    filterNotes: 'Notes',
    completedBadge: 'Completed',
    addTaskBtn: 'Add Task',
    apptsTitle: 'My Schedule',
    addApptBtn: 'Add Event',
    analyticsTitle: 'Performance',
    analyticsSub: 'Real-time metrics from your actual records',
    completionRate: 'Completion',
    apptsCount: 'Events / Visits',
    remainingTasks: 'Remaining',
    completedTasks: 'Completed',
    welcomeUser: 'Welcome,',
    defaultUserName: 'BrainBox User',
    accountTitle: 'Account & Plans',
    settingsTitle: 'Settings',
    pulseText: (appts, tasks) => `📅 ${appts} Events Today • ⏳ ${tasks} Tasks Left`,
    prayerTimesLabel: 'Prayer Times & Smart Sync',
    signOutBtn: 'Sign Out',
    languageLabel: 'App Language',
    themeLabel: 'Appearance Theme',
    darkMode: 'Dark (Black & Gold)',
    lightMode: 'Light (Ivory & Gold)',
    plansTitle: 'Account & Plans',
    alarmHeading: 'Scheduled Event Now!',
    alarmDismiss: 'Dismiss Alarm',
    alarmSnooze: 'Snooze 5 Mins',
    alarmMute: 'Mute Ring',
    alarmUnmute: 'Unmute Ring',
    searchPlaceholder: 'Search tasks & events...',
    visitOutcomeLabel: 'Visit / Follow-up Outcome:',
  }
};

const CITY_PRAYER_TIMES = {
  'Cairo, Egypt': [
    { nameAr: 'الفجر', nameEn: 'Fajr', mins: 306 },
    { nameAr: 'الظهر', nameEn: 'Dhuhr', mins: 706 },
    { nameAr: 'العصر', nameEn: 'Asr', mins: 876 },
    { nameAr: 'المغرب', nameEn: 'Maghrib', mins: 1016 },
    { nameAr: 'العشاء', nameEn: 'Isha', mins: 1099 },
  ],
  'Ismailia, Egypt': [
    { nameAr: 'الفجر', nameEn: 'Fajr', mins: 302 },
    { nameAr: 'الظهر', nameEn: 'Dhuhr', mins: 702 },
    { nameAr: 'العصر', nameEn: 'Asr', mins: 872 },
    { nameAr: 'المغرب', nameEn: 'Maghrib', mins: 1012 },
    { nameAr: 'العشاء', nameEn: 'Isha', mins: 1095 },
  ],
  'Riyadh, KSA': [
    { nameAr: 'الفجر', nameEn: 'Fajr', mins: 301 },
    { nameAr: 'الظهر', nameEn: 'Dhuhr', mins: 704 },
    { nameAr: 'العصر', nameEn: 'Asr', mins: 883 },
    { nameAr: 'المغرب', nameEn: 'Maghrib', mins: 1024 },
    { nameAr: 'العشاء', nameEn: 'Isha', mins: 1114 },
  ],
  'Dubai, UAE': [
    { nameAr: 'الفجر', nameEn: 'Fajr', mins: 327 },
    { nameAr: 'الظهر', nameEn: 'Dhuhr', mins: 731 },
    { nameAr: 'العصر', nameEn: 'Asr', mins: 911 },
    { nameAr: 'المغرب', nameEn: 'Maghrib', mins: 1052 },
    { nameAr: 'العشاء', nameEn: 'Isha', mins: 1129 },
  ]
};

const GoldWavesBackground = ({ isDark }) => (
  <svg className={`pointer-events-none fixed inset-0 w-full h-full z-0 ${isDark ? 'opacity-40' : 'opacity-25'}`} viewBox="0 0 400 800" preserveAspectRatio="none">
    {[...Array(14)].map((_, i) => (
      <path key={`top-${i}`} d={`M -50 ${80 + i * 7} Q 150 ${160 - i * 5}, 450 ${40 + i * 9}`} fill="none" stroke="#D99B1E" strokeOpacity="0.35" strokeWidth="0.9" />
    ))}
    {[...Array(16)].map((_, i) => (
      <path key={`bot-${i}`} d={`M -50 ${660 + i * 6} Q 200 ${560 + i * 8}, 450 ${680 - i * 5}`} fill="none" stroke="#D99B1E" strokeOpacity="0.25" strokeWidth="1" />
    ))}
  </svg>
);

const BrainBoxLogoSvg = ({ className = "w-10 h-10" }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/>
    <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/>
    <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>
  </svg>
);

export default function App() {
  const [lang, setLang] = useState('ar');
  const [theme, setTheme] = useState('light');
  const isDark = theme === 'dark';
  const t = TRANSLATIONS[lang];

  const [activeTab, setActiveTab] = useState('home');
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState(null);
  const explicitSignOutRef = useRef(false);

  const [tasks, setTasks] = useState([]);
  const [notes, setNotes] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');

  const [prayerEnabled, setPrayerEnabled] = useState(true);
  const [prayerCity, setPrayerCity] = useState('Cairo, Egypt');
  const [prayerConflict, setPrayerConflict] = useState(null);

  const [isUnlimitedVip, setIsUnlimitedVip] = useState(false);
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [activePlanName, setActivePlanName] = useState('Free Welcome Tier');
  const [voiceCredits, setVoiceCredits] = useState(100);
  const [userNotifsEnabled, setUserNotifsEnabled] = useState(true);
  const [giftBannerAmount, setGiftBannerAmount] = useState(null);
  const [giftInputs, setGiftInputs] = useState({});
  const [allUsersList, setAllUsersList] = useState([]);
  const [pendingOrderTier, setPendingOrderTier] = useState(null);
  const [showAdminModal, setShowAdminModal] = useState(false);

  const [showAdModal, setShowAdModal] = useState(false);
  const [adSecondsLeft, setAdSecondsLeft] = useState(5);
  const [adReadyToClaim, setAdReadyToClaim] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSignUpMode, setIsSignUpMode] = useState(false);
  const [authError, setAuthError] = useState('');
  const [unauthorizedDomain, setUnauthorizedDomain] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  const [activeAlarm, setActiveAlarm] = useState(null);
  const [isAlarmMuted, setIsAlarmMuted] = useState(false);
  const audioCtxRef = useRef(null);
  const ringIntervalRef = useRef(null);
  const triggeredAlertsRef = useRef(new Set());

  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [transcript, setTranscript] = useState('');
  const transcriptRef = useRef('');
  const [manualPrompt, setManualPrompt] = useState('');
  const [aiPreview, setAiPreview] = useState(null);

  const [taskFilter, setTaskFilter] = useState('all');
  const [showDrawer, setShowDrawer] = useState(false);
  const [showPlansModal, setShowPlansModal] = useState(false);
  const [showAddTaskModal, setShowAddTaskModal] = useState(false);
  const [showAddApptModal, setShowAddApptModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [outcomeTarget, setOutcomeTarget] = useState(null);
  const [outcomeNote, setOutcomeNote] = useState('');
  const [createFollowUp, setCreateFollowUp] = useState(true);
  const [toast, setToast] = useState('');

  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskImportant, setNewTaskImportant] = useState(false);
  const [newApptTitle, setNewApptTitle] = useState('');
  const [newApptTime24, setNewApptTime24] = useState('10:00');
  const [newApptLocation, setNewApptLocation] = useState('Headquarters');

  const recognitionRef = useRef(null);
  const timerRef = useRef(null);

  const showNotification = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3800);
  };

  useEffect(() => {
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    if (!auth) {
      setAuthReady(true);
      return;
    }

    let isMounted = true;

    const initAuth = async () => {
      try {
        const res = await getRedirectResult(auth);
        if (res?.user && isMounted) {
          explicitSignOutRef.current = false;
          setUser(res.user);
          setAuthReady(true);
          setAuthLoading(false);
        }
      } catch (err) {
        if (!isMounted) return;
        if (err?.code === 'auth/unauthorized-domain') {
          setUnauthorizedDomain(window.location.hostname);
        } else if (err?.message) {
          setAuthError(err.message);
        }
      }
    };

    initAuth();

    const unsub = onAuthStateChanged(auth, (currentUser) => {
      if (!isMounted) return;
      if (currentUser) {
        explicitSignOutRef.current = false;
        setUser(currentUser);
        setAuthReady(true);
        setAuthLoading(false);
      } else if (explicitSignOutRef.current) {
        setUser(null);
        setAuthReady(true);
        setAuthLoading(false);
      } else {
        setTimeout(() => {
          if (isMounted) {
            setUser(auth.currentUser || null);
            setAuthReady(true);
            setAuthLoading(false);
          }
        }, 900);
      }
    });

    return () => {
      isMounted = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!user || !db) return;
    const isOwnerEmail = user.email?.toLowerCase() === ADMIN_EMAIL;
    const userDocRef = doc(db, 'users', user.uid);

    const unsubUserDoc = onSnapshot(userDocRef, (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        const adminFlag = isOwnerEmail || data.role === 'admin';
        setIsAdminUser(adminFlag);
        if (typeof data.voiceCredits === 'number') setVoiceCredits(data.voiceCredits);
        if (typeof data.isUnlimitedVip === 'boolean' || adminFlag) setIsUnlimitedVip(adminFlag || data.isUnlimitedVip);
        if (data.activePlanName || adminFlag) setActivePlanName(adminFlag ? 'Admin VIP Unlimited' : data.activePlanName);
        if (typeof data.notificationsEnabled === 'boolean') setUserNotifsEnabled(data.notificationsEnabled);
        if (typeof data.pendingGift === 'number' && data.pendingGift > 0) {
          setGiftBannerAmount(data.pendingGift);
        }
        if (Array.isArray(data.notes)) setNotes(data.notes);
        if (data.lang) setLang(data.lang);
        if (data.theme) setTheme(data.theme);
        if (typeof data.prayerEnabled === 'boolean') setPrayerEnabled(data.prayerEnabled);
        if (data.prayerCity) setPrayerCity(data.prayerCity);
        if (isOwnerEmail && data.role !== 'admin') {
          setDoc(userDocRef, { role: 'admin', isUnlimitedVip: true, activePlanName: 'Admin VIP Unlimited' }, { merge: true }).catch(() => {});
        }
      } else {
        setIsAdminUser(isOwnerEmail);
        setIsUnlimitedVip(isOwnerEmail);
        setActivePlanName(isOwnerEmail ? 'Admin VIP Unlimited' : 'Free Welcome Tier');
        setDoc(userDocRef, {
          email: user.email || '',
          displayName: user.displayName || user.email?.split('@')[0] || '',
          role: isOwnerEmail ? 'admin' : 'user',
          isUnlimitedVip: isOwnerEmail,
          activePlanName: isOwnerEmail ? 'Admin VIP Unlimited' : 'Free Welcome Tier',
          voiceCredits: 100,
          notificationsEnabled: true,
          pendingGift: 0,
          notes: [],
          lang,
          theme,
          prayerEnabled,
          prayerCity,
          createdAt: serverTimestamp()
        }, { merge: true }).catch(() => {});
      }
    }, () => {});

    let unsubAllUsers = () => {};
    if (isOwnerEmail) {
      unsubAllUsers = onSnapshot(collection(db, 'users'), (snap) => {
        setAllUsersList(snap.docs.map(d => ({ uid: d.id, ...d.data() })));
      }, () => {});
    }

    const qTasks = query(collection(db, 'tasks'), where('uid', '==', user.uid));
    const unsubTasks = onSnapshot(qTasks, (snap) => {
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, () => {});

    const qAppts = query(collection(db, 'appointments'), where('uid', '==', user.uid));
    const unsubAppts = onSnapshot(qAppts, (snap) => {
      setAppointments(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, () => {});

    return () => { unsubUserDoc(); unsubAllUsers(); unsubTasks(); unsubAppts(); };
  }, [user]);

  const handleGoogleSignIn = async () => {
    if (!auth || !googleProvider) return;
    setAuthError('');
    setUnauthorizedDomain('');
    setAuthLoading(true);
    explicitSignOutRef.current = false;
    try {
      await setPersistence(auth, browserLocalPersistence);
      const result = await signInWithPopup(auth, googleProvider);
      if (result?.user) {
        setUser(result.user);
        setAuthReady(true);
      }
      setAuthLoading(false);
    } catch (err) {
      if (err?.code === 'auth/unauthorized-domain') {
        setUnauthorizedDomain(window.location.hostname);
        setAuthLoading(false);
        return;
      }
      if (
        err?.code === 'auth/popup-blocked' ||
        err?.code === 'auth/popup-closed-by-user' ||
        err?.code === 'auth/operation-not-supported-in-this-environment'
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redErr) {
          setAuthError(redErr.message);
        }
      } else {
        setAuthError(err.message);
      }
      setAuthLoading(false);
    }
  };

  const handleEmailAuth = async (e) => {
    e.preventDefault();
    if (!auth || !email || !password) return;
    setAuthError('');
    setAuthLoading(true);
    explicitSignOutRef.current = false;
    try {
      await setPersistence(auth, browserLocalPersistence);
      if (isSignUpMode) {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleFullSignOut = async () => {
    explicitSignOutRef.current = true;
    setShowDrawer(false);
    setUser(null);
    if (auth) {
      try { await signOut(auth); } catch (e) {}
    }
  };

  const saveUserField = async (fields) => {
    if (!user || !db) return;
    try { await setDoc(doc(db, 'users', user.uid), fields, { merge: true }); } catch (e) {}
  };

  const claimGiftBanner = async () => {
    setGiftBannerAmount(null);
    await saveUserField({ pendingGift: 0 });
  };

  const adminAdjustCreditsByOne = async (targetUid, currentCredits, delta) => {
    if (!isAdminUser || !db) return;
    const nextCredits = Math.max(0, Number(currentCredits || 0) + delta);
    try {
      await setDoc(doc(db, 'users', targetUid), { voiceCredits: nextCredits }, { merge: true });
    } catch (e) {}
  };

  const adminSendGift = async (targetUid, currentCredits) => {
    if (!isAdminUser || !db) return;
    const amount = Math.max(1, parseInt(giftInputs[targetUid] || '20', 10) || 20);
    try {
      await setDoc(doc(db, 'users', targetUid), {
        voiceCredits: Number(currentCredits || 0) + amount,
        pendingGift: amount
      }, { merge: true });
      setGiftInputs({ ...giftInputs, [targetUid]: '' });
      showNotification(`🎁 تم إرسال ${amount} فويس هدية!`);
    } catch (e) {}
  };

  const adminToggleUserNotifs = async (targetUid, currentStatus) => {
    if (!isAdminUser || !db) return;
    const nextState = currentStatus === false ? true : false;
    try {
      await setDoc(doc(db, 'users', targetUid), { notificationsEnabled: nextState }, { merge: true });
      showNotification(nextState ? '🔔 تم تفعيل الإشعارات' : '🔕 تم إيقاف الإشعارات');
    } catch (e) {}
  };

  useEffect(() => {
    if (!showAdModal) return;
    const timer = setInterval(() => {
      setAdSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setAdReadyToClaim(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [showAdModal]);

  const startAlarmSound = () => {
    try {
      if (navigator.vibrate) navigator.vibrate([500, 250, 500, 250, 500]);
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const playChime = () => {
        if (isAlarmMuted) return;
        const now = ctx.currentTime;
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + idx * 0.14);
          gain.gain.setValueAtTime(0.001, now + idx * 0.14);
          gain.gain.exponentialRampToValueAtTime(0.24, now + idx * 0.14 + 0.04);
          gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.6);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.14);
          osc.stop(now + idx * 0.14 + 0.65);
        });
      };
      playChime();
      ringIntervalRef.current = setInterval(playChime, 2000);
    } catch (e) {}
  };

  const stopAlarmSound = () => {
    if (ringIntervalRef.current) clearInterval(ringIntervalRef.current);
    if (navigator.vibrate) try { navigator.vibrate(0); } catch (e) {}
    if (audioCtxRef.current) try { audioCtxRef.current.close(); } catch (e) {}
    if (document.fullscreenElement) try { document.exitFullscreen(); } catch (e) {}
  };

  const triggerFullScreenAlarm = (appt) => {
    if (!userNotifsEnabled) return;
    setIsAlarmMuted(false);
    setActiveAlarm(appt);
    startAlarmSound();
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } catch (e) {}
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(`⏰ ${appt.title}`, {
          body: `${appt.time} ${appt.period} • ${appt.location || ''}`,
          requireInteraction: true,
          renotify: true,
          tag: 'brainbox-fullscreen-alarm'
        });
      } catch (e) {}
    }
  };

  const dismissAlarm = () => {
    stopAlarmSound();
    setActiveAlarm(null);
  };

  const snoozeAlarm = () => {
    const snoozed = activeAlarm;
    stopAlarmSound();
    setActiveAlarm(null);
    showNotification(lang === 'ar' ? '⏰ تم تأجيل المنبه 5 دقائق' : '⏰ Snoozed for 5 minutes');
    setTimeout(() => { if (snoozed) triggerFullScreenAlarm(snoozed); }, 5 * 60 * 1000);
  };

  useEffect(() => {
    const checker = setInterval(() => {
      if (!userNotifsEnabled) return;
      const now = new Date();
      const nowMins = now.getHours() * 60 + now.getMinutes();
      const todayKey = now.toISOString().slice(0, 10);
      appointments.forEach((appt) => {
        if ((appt.dayOffset || 0) !== 0 || !appt.time24) return;
        const [h, m] = appt.time24.split(':').map(Number);
        const apptMins = h * 60 + m;
        const exactKey = `${todayKey}-${appt.id}-exact`;
        if (nowMins === apptMins && !triggeredAlertsRef.current.has(exactKey)) {
          triggeredAlertsRef.current.add(exactKey);
          triggerFullScreenAlarm(appt);
        }
      });
    }, 10000);
    return () => clearInterval(checker);
  }, [appointments, userNotifsEnabled]);

  const formatTime12 = (t24) => {
    const [hStr, mStr] = t24.split(':');
    let h = parseInt(hStr, 10) || 10;
    const m = mStr || '00';
    let period = lang === 'ar' ? 'صباحاً' : 'AM';
    if (h >= 12) {
      period = lang === 'ar' ? (h < 16 ? 'ظهراً' : h < 19 ? 'عصراً' : 'مساءً') : 'PM';
      if (h > 12) h -= 12;
    } else if (h === 0) h = 12;
    return { time: `${String(h).padStart(2, '0')}:${m}`, period };
  };

  const parseCommandWithAI = (text) => {
    const clean = text.trim();
    if (!clean) return;
    const isNote = /(ملاحظة|فكرة|note|idea)/i.test(clean);
    const isAppointment = /(اجتماع|موعد|مقابلة|زيارة|الساعة|صباحا|صباحاً|مساء|مساءً|ظهرا|ظهراً|عصرا|عصراً|meeting|appointment|pm|am)/i.test(clean);
    const timeMatch = clean.match(/(\d{1,2})(?::(\d{2}))?/);
    let h24 = 10;
    let mm = '00';
    if (timeMatch) {
      h24 = Math.min(23, Math.max(0, parseInt(timeMatch[1], 10)));
      mm = String(Math.min(59, Math.max(0, parseInt(timeMatch[2] || '0', 10)))).padStart(2, '0');
      if (/(مساء|عصر|ظهر|pm)/i.test(clean) && h24 < 12) h24 += 12;
    }
    const time24 = `${String(h24).padStart(2, '0')}:${mm}`;
    const formatted = formatTime12(time24);
    setAiPreview({
      kind: isNote ? 'note' : isAppointment ? 'appointment' : 'task',
      title: clean,
      time24,
      time: formatted.time,
      period: formatted.period,
      location: lang === 'ar' ? 'مقر العميل' : 'Client Office',
      dayOffset: /(غد|بكرة|tomorrow)/i.test(clean) ? 1 : 0
    });
  };

  const stopAndFinalizeVoice = () => {
    setIsRecording(false);
    clearInterval(timerRef.current);
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch (e) {}
    }
    const finalText = transcriptRef.current.trim();
    if (finalText) {
      if (!isUnlimitedVip) saveUserField({ voiceCredits: Math.max(0, voiceCredits - 1) });
      parseCommandWithAI(finalText);
      transcriptRef.current = '';
      setTranscript('');
    } else {
      showNotification(lang === 'ar' ? 'لم يُلتقط صوت واضح — تأكد من إذن المايك أو اكتب بالأسفل' : 'No speech detected — check mic permission or type below');
    }
  };

  const toggleRecording = () => {
    if (isRecording) {
      stopAndFinalizeVoice();
      return;
    }
    if (!isUnlimitedVip && voiceCredits <= 0) {
      setShowPlansModal(true);
      return;
    }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showNotification(lang === 'ar' ? 'المتصفح الحالي لا يدعم التسجيل المباشر — اكتب بالأسفل' : 'Speech recognition unsupported — type below');
      return;
    }

    transcriptRef.current = '';
    setTranscript('');
    setAiPreview(null);
    setIsRecording(true);
    setRecordingSeconds(0);

    timerRef.current = setInterval(() => {
      setRecordingSeconds((prev) => {
        if (prev >= 10) {
          stopAndFinalizeVoice();
          return 10;
        }
        return prev + 1;
      });
    }, 1000);

    try {
      const recognition = new SpeechRecognition();
      recognition.lang = lang === 'ar' ? 'ar-EG' : 'en-US';
      recognition.continuous = false;
      recognition.interimResults = true;

      recognition.onresult = (event) => {
        let fullText = '';
        for (let i = 0; i < event.results.length; i++) {
          fullText += event.results[i][0].transcript + ' ';
        }
        const cleaned = fullText.trim();
        transcriptRef.current = cleaned;
        setTranscript(cleaned);
      };

      recognition.onerror = (event) => {
        setIsRecording(false);
        clearInterval(timerRef.current);
        if (event.error === 'not-allowed') {
          showNotification(lang === 'ar' ? '⚠️ يرجى السماح بإذن الميكروفون من إعدادات المتصفح' : '⚠️ Please allow microphone access');
        }
      };

      recognition.onend = () => {
        setIsRecording(false);
        clearInterval(timerRef.current);
        const captured = transcriptRef.current.trim();
        if (captured) {
          if (!isUnlimitedVip) saveUserField({ voiceCredits: Math.max(0, voiceCredits - 1) });
          parseCommandWithAI(captured);
          transcriptRef.current = '';
          setTranscript('');
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (e) {
      setIsRecording(false);
      clearInterval(timerRef.current);
      showNotification(lang === 'ar' ? 'تعذّر فتح الميكروفون — استخدم الكتابة السريعة بالأسفل' : 'Mic unavailable — use quick input below');
    }
  };

  const checkPrayerOverlap = (time24) => {
    if (!prayerEnabled) return null;
    const [h, m] = time24.split(':').map(Number);
    const targetMins = h * 60 + m;
    const schedule = CITY_PRAYER_TIMES[prayerCity] || CITY_PRAYER_TIMES['Cairo, Egypt'];
    for (const p of schedule) {
      if (Math.abs(targetMins - p.mins) <= 15) {
        const shifted = p.mins + 20;
        return {
          prayer: p,
          suggestedTime24: `${String(Math.floor(shifted / 60) % 24).padStart(2, '0')}:${String(shifted % 60).padStart(2, '0')}`
        };
      }
    }
    return null;
  };

  const confirmAiItem = async (overrideTime24 = null) => {
    if (!aiPreview || !user || !db) return;
    const finalTime24 = overrideTime24 || aiPreview.time24;
    if (aiPreview.kind === 'appointment' && !overrideTime24) {
      const conflict = checkPrayerOverlap(finalTime24);
      if (conflict) {
        setPrayerConflict({ ...conflict, source: 'ai' });
        return;
      }
    }
    if (aiPreview.kind === 'note') {
      await saveUserField({ notes: [{ id: Date.now().toString(), content: aiPreview.title, createdAtLabel: 'اليوم' }, ...notes] });
      setTaskFilter('notes');
      setActiveTab('tasks');
    } else if (aiPreview.kind === 'appointment') {
      const fmt = formatTime12(finalTime24);
      await addDoc(collection(db, 'appointments'), {
        uid: user.uid,
        title: aiPreview.title,
        time24: finalTime24,
        time: fmt.time,
        period: fmt.period,
        location: aiPreview.location,
        dayOffset: aiPreview.dayOffset,
        outcome: '',
        createdAt: serverTimestamp()
      });
      setActiveTab('appointments');
    } else {
      await addDoc(collection(db, 'tasks'), {
        uid: user.uid,
        title: aiPreview.title,
        dateLabel: aiPreview.dayOffset === 1 ? 'غداً' : 'اليوم',
        important: true,
        completed: false,
        outcome: '',
        createdAt: serverTimestamp()
      });
      setActiveTab('tasks');
    }
    setAiPreview(null);
    setTranscript('');
    showNotification('✅ تم الحفظ');
  };

  const handleAddTaskSubmit = async (e) => {
    e.preventDefault();
    if (!newTaskTitle.trim() || !user || !db) return;
    await addDoc(collection(db, 'tasks'), {
      uid: user.uid,
      title: newTaskTitle.trim(),
      dateLabel: lang === 'ar' ? 'اليوم' : 'Today',
      important: newTaskImportant,
      completed: false,
      outcome: '',
      createdAt: serverTimestamp()
    });
    setNewTaskTitle('');
    setShowAddTaskModal(false);
    showNotification('✅ تم حفظ المهمة');
  };

  const handleAddApptSubmit = async (e, overrideTime24 = null) => {
    if (e) e.preventDefault();
    if (!newApptTitle.trim() || !user || !db) return;
    const finalTime24 = overrideTime24 || newApptTime24;
    if (!overrideTime24) {
      const conflict = checkPrayerOverlap(finalTime24);
      if (conflict) {
        setPrayerConflict({ ...conflict, source: 'modal' });
        return;
      }
    }
    const fmt = formatTime12(finalTime24);
    await addDoc(collection(db, 'appointments'), {
      uid: user.uid,
      title: newApptTitle.trim(),
      time24: finalTime24,
      time: fmt.time,
      period: fmt.period,
      location: newApptLocation,
      dayOffset: 0,
      outcome: '',
      createdAt: serverTimestamp()
    });
    setNewApptTitle('');
    setShowAddApptModal(false);
    showNotification('✅ تم حفظ الموعد وتفعيل المنبه');
  };

  const handleSaveVisitOutcome = async (e) => {
    e.preventDefault();
    if (!outcomeTarget || !outcomeNote.trim() || !user || !db) return;
    if (outcomeTarget.kind === 'task') {
      await updateDoc(doc(db, 'tasks', outcomeTarget.item.id), { outcome: outcomeNote.trim(), completed: true, dateLabel: t.completedBadge });
    } else {
      await updateDoc(doc(db, 'appointments', outcomeTarget.item.id), { outcome: outcomeNote.trim() });
    }
    if (createFollowUp) {
      await addDoc(collection(db, 'tasks'), {
        uid: user.uid,
        title: `متابعة: ${outcomeTarget.item.title} (${outcomeNote.trim()})`,
        dateLabel: lang === 'ar' ? 'غداً' : 'Tomorrow',
        important: true,
        completed: false,
        outcome: '',
        createdAt: serverTimestamp()
      });
    }
    setOutcomeTarget(null);
    setOutcomeNote('');
    showNotification('✅ تم تسجيل النتيجة والمتابعة');
  };

  const completedCount = tasks.filter(tk => tk.completed).length;
  const remainingCount = tasks.filter(tk => !tk.completed).length;
  const completionRate = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0;

  const filteredTasks = tasks.filter(tk => {
    if (searchQuery && !tk.title?.toLowerCase().includes(searchQuery.toLowerCase())) return false;
    if (taskFilter === 'today') return (tk.dateLabel === 'اليوم' || tk.dateLabel === 'Today') && !tk.completed;
    if (taskFilter === 'important') return tk.important && !tk.completed;
    if (taskFilter === 'completed') return tk.completed;
    return true;
  });

  const bgMain = isDark ? 'bg-[#070707] text-white' : 'bg-[#FAF7F0] text-[#1A160E]';
  const cardSurface = isDark ? 'bg-[#17130B]/95 border-[#F5B82E]/45' : 'bg-white/95 border-[#D99B1E]/40 shadow-sm';
  const pillContainer = isDark ? 'bg-[#12100B]/90 border-[#F5B82E]/40' : 'bg-white border-[#D99B1E]/40';
  const subText = isDark ? 'text-gray-300' : 'text-gray-600';
  const modalBg = isDark ? 'bg-[#12100B] border-[#F5B82E] text-white' : 'bg-white border-[#D99B1E] text-[#1A160E]';
  const inputBg = isDark ? 'bg-black/60 border-[#F5B82E]/40 text-white' : 'bg-[#FAF7F0] border-[#D99B1E]/40 text-[#1A160E]';

  if (!authReady) {
    return <div className="min-h-screen bg-[#070707] flex items-center justify-center text-[#F5B82E]"><BrainBoxLogoSvg className="w-16 h-16 animate-pulse" /></div>;
  }

  if (!user) {
    return (
      <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className={`min-h-screen flex items-center justify-center p-5 relative overflow-hidden ${bgMain}`}>
        <GoldWavesBackground isDark={isDark} />
        <div className={`w-full max-w-sm border-2 border-[#F5B82E] rounded-3xl p-6 shadow-2xl relative z-10 ${modalBg}`}>
          <div className="flex justify-center mb-4">
            <div className="w-16 h-16 rounded-2xl border-2 border-[#F5B82E] bg-[#F5B82E]/15 flex items-center justify-center text-[#D99B1E]">
              <BrainBoxLogoSvg className="w-10 h-10" />
            </div>
          </div>
          <h2 className="text-xl font-black text-[#D99B1E] text-center mb-1">{t.authWelcomeTitle}</h2>
          <p className={`text-xs text-center mb-5 ${subText}`}>{t.authWelcomeSub}</p>

          {unauthorizedDomain && (
            <div className="mb-3 p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-400 text-[11px] text-center space-y-1.5">
              <div>أضف هذا الرابط في Firebase Authorized Domains:</div>
              <div className="font-mono font-black text-white select-all" dir="ltr">{unauthorizedDomain}</div>
            </div>
          )}

          {authError && <div className="mb-3 p-2.5 rounded-xl bg-red-500/15 border border-red-500/40 text-red-400 text-xs text-center">{authError}</div>}

          <button
            onClick={handleGoogleSignIn}
            disabled={authLoading}
            className="w-full py-3.5 rounded-2xl bg-gradient-to-l from-[#FFE066] via-[#F5B82E] to-[#D99B1E] text-black font-black text-sm shadow-md flex items-center justify-center gap-2 mb-4 disabled:opacity-60"
          >
            <span>G</span>
            <span>{authLoading ? 'جاري الاتصال...' : t.continueGoogle}</span>
          </button>

          <div className="text-center text-[11px] opacity-60 mb-3">{t.orWithEmail}</div>
          <form onSubmit={handleEmailAuth} className="space-y-3">
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" dir="ltr" className={`w-full p-3 rounded-xl border text-xs ${inputBg}`} />
            <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" dir="ltr" className={`w-full p-3 rounded-xl border text-xs ${inputBg}`} />
            <button type="submit" disabled={authLoading} className="w-full py-3 rounded-xl bg-[#F5B82E]/20 border border-[#F5B82E] text-[#D99B1E] font-black text-xs">
              {isSignUpMode ? 'إنشاء حساب جديد' : 'تسجيل الدخول'}
            </button>
          </form>
          <button type="button" onClick={() => setIsSignUpMode(!isSignUpMode)} className="w-full mt-3 text-center text-xs text-[#D99B1E] hover:underline">
            {isSignUpMode ? 'لديك حساب بالفعل؟ تسجيل الدخول' : 'مستخدم جديد؟ إنشاء حساب'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className={`min-h-screen flex justify-center relative overflow-hidden ${bgMain}`}>
      <GoldWavesBackground isDark={isDark} />
      {toast && <div className="fixed top-5 z-50 bg-[#16130C] border border-[#F5B82E] text-[#FFE066] px-5 py-2.5 rounded-full text-xs font-bold shadow-xl">{toast}</div>}

      {/* بطاقة تهنئة الهدية لليوزر */}
      {giftBannerAmount > 0 && (
        <div className="fixed inset-0 z-[80] bg-black/80 flex items-center justify-center p-5">
          <div className={`w-full max-w-sm border-2 border-[#F5B82E] rounded-3xl p-6 text-center shadow-[0_0_50px_rgba(245,184,46,0.5)] ${modalBg}`}>
            <div className="w-16 h-16 mx-auto mb-3 rounded-full bg-[#F5B82E]/20 border-2 border-[#F5B82E] flex items-center justify-center text-3xl">🎁</div>
            <h3 className="font-black text-lg text-[#D99B1E] mb-2">
              مبروك! جالك {giftBannerAmount} فويس هدية إضافية من التطبيق 🎉
            </h3>
            <p className={`text-xs mb-4 ${subText}`}>تمت إضافة الهدية إلى رصيدك الآن ويمكنك استخدامها فوراً.</p>
            <button onClick={claimGiftBanner} className="w-full py-3 rounded-2xl bg-gradient-to-l from-[#FFE066] via-[#F5B82E] to-[#D99B1E] text-black font-black text-sm">
              شكراً! استلام الهدية ✨
            </button>
          </div>
        </div>
      )}

      {/* المنبه الكامل بملء الشاشة */}
      {activeAlarm && (
        <div className="fixed inset-0 w-screen h-screen z-[99999] bg-[#070707] flex flex-col items-center justify-between p-6 text-white text-center">
          <div className="mt-4">
            <span className="px-5 py-2 rounded-full bg-[#F5B82E]/20 border-2 border-[#F5B82E] text-[#FFE066] text-xs font-black animate-pulse">{t.alarmHeading}</span>
          </div>
          <div className="my-auto flex flex-col items-center">
            <div className="w-40 h-40 rounded-full flex items-center justify-center mb-6 border-4 border-[#F5B82E] bg-[#1E1708] shadow-[0_0_80px_rgba(245,184,46,0.8)]">
              <BellRing className="w-20 h-20 text-[#FFE066] animate-bell" />
            </div>
            <h2 className="text-3xl font-black mb-2">{activeAlarm.title}</h2>
            <div className="text-3xl font-black text-[#FFE066] mb-2" dir="ltr">{activeAlarm.time} {activeAlarm.period}</div>
            {activeAlarm.location && <p className="text-sm text-gray-300">📍 {activeAlarm.location}</p>}
          </div>
          <div className="w-full max-w-sm space-y-3 mb-4">
            <button onClick={dismissAlarm} className="w-full py-4 rounded-2xl bg-gradient-to-l from-[#FFE066] via-[#F5B82E] to-[#D99B1E] text-black font-black text-lg">{t.alarmDismiss}</button>
            <div className="grid grid-cols-2 gap-3">
              <button onClick={snoozeAlarm} className="py-3 rounded-2xl bg-[#1A150B] border border-[#F5B82E]/50 text-[#FFE066] font-bold text-sm">{t.alarmSnooze}</button>
              <button onClick={() => setIsAlarmMuted(!isAlarmMuted)} className="py-3 rounded-2xl bg-[#1A150B] border border-[#F5B82E]/50 text-gray-200 font-bold text-sm">
                {isAlarmMuted ? t.alarmUnmute : t.alarmMute}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* القائمة الجانبية */}
      {showDrawer && (
        <div className="fixed inset-0 z-50 bg-black/80 flex justify-start" onClick={() => setShowDrawer(false)}>
          <div onClick={(e) => e.stopPropagation()} className={`w-72 max-w-[82%] h-full p-5 flex flex-col justify-between ${isDark ? 'bg-[#0F0D09] text-white' : 'bg-white text-[#1A160E]'}`}>
            <div>
              <div className="pb-4 border-b border-[#F5B82E]/25">
                <div className={`text-[11px] ${subText}`}>{t.welcomeUser}</div>
                <div className="font-black text-sm text-[#D99B1E]">{user.displayName || user.email?.split('@')[0] || t.defaultUserName}</div>
                <div className="text-[10px] opacity-60 truncate" dir="ltr">{user.email}</div>
              </div>
              <div className="mt-4 space-y-2 text-sm font-extrabold">
                {isAdminUser && (
                  <button onClick={() => { setShowDrawer(false); setShowAdminModal(true); }} className="w-full flex items-center justify-between p-3.5 rounded-2xl bg-[#F5B82E]/20 border border-[#F5B82E] text-[#D99B1E]">
                    <span className="flex items-center gap-2"><Crown className="w-5 h-5" /> إدارة المستخدمين</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#F5B82E] text-black">{allUsersList.length}</span>
                  </button>
                )}
                <button onClick={() => { setActiveTab('tasks'); setShowDrawer(false); }} className="w-full flex items-center gap-3 p-3.5 rounded-2xl"><CheckSquare className="w-5 h-5 text-[#D99B1E]" /><span>{t.navTasks}</span></button>
                <button onClick={() => { setActiveTab('appointments'); setShowDrawer(false); }} className="w-full flex items-center gap-3 p-3.5 rounded-2xl"><Calendar className="w-5 h-5 text-[#D99B1E]" /><span>{t.navAppts}</span></button>
                <button onClick={() => { setShowDrawer(false); setShowPlansModal(true); }} className="w-full flex items-center gap-3 p-3.5 rounded-2xl"><UserCheck className="w-5 h-5 text-[#D99B1E]" /><span>{t.accountTitle}</span></button>
                <button onClick={() => { setShowDrawer(false); setShowSettingsModal(true); }} className="w-full flex items-center gap-3 p-3.5 rounded-2xl"><Settings className="w-5 h-5 text-[#D99B1E]" /><span>{t.settingsTitle}</span></button>
              </div>
            </div>
            <button onClick={handleFullSignOut} className="w-full py-3 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-500 font-extrabold text-sm flex items-center justify-center gap-2">
              <LogOut className="w-4 h-4" /><span>{t.signOutBtn}</span>
            </button>
          </div>
        </div>
      )}

      {/* جسم التطبيق */}
      <div className="w-full max-w-[430px] min-h-screen flex flex-col justify-between relative z-10 px-4 pt-5 pb-28">
        <header className="flex items-center justify-between mb-3">
          {activeTab === 'home' ? (
            <button onClick={() => setShowDrawer(true)} className="p-2 rounded-xl text-[#F5B82E]"><Menu className="w-7 h-7" /></button>
          ) : (
            <button onClick={() => setActiveTab('home')} className="p-2 rounded-xl"><ChevronRight className="w-7 h-7" /></button>
          )}
          <div className="flex items-center gap-2" dir="ltr">
            <BrainBoxLogoSvg className="w-7 h-7 text-[#D99B1E]" />
            <span className="text-xl font-extrabold text-[#D99B1E]">BrainBox</span>
          </div>
          {isAdminUser ? (
            <button onClick={() => setShowAdminModal(true)} className="px-2.5 py-1 rounded-full bg-[#F5B82E] text-black font-black text-[10px] flex items-center gap-1">
              <Crown className="w-3.5 h-3.5" /> Admin
            </button>
          ) : (
            <button onClick={() => setShowPlansModal(true)} className="p-2 rounded-full border border-[#F5B82E]/50 text-[#D99B1E]"><Crown className="w-4 h-4" /></button>
          )}
        </header>

        {activeTab === 'home' && (
          <main className="flex-1 flex flex-col items-center justify-center text-center px-2">
            <button onClick={() => setActiveTab('appointments')} className={`mb-4 px-4 py-1.5 rounded-full border text-[11px] font-extrabold ${isDark ? 'bg-[#17130B]/80 border-[#F5B82E]/45 text-[#FFE066]' : 'bg-white/85 border-[#D99B1E]/45 text-[#8A5A00]'}`}>
              {t.pulseText(appointments.length, remainingCount)}
            </button>
            <h1 className="text-4xl font-black mb-2">{t.speakNow}</h1>
            <p className={`text-sm whitespace-pre-line mb-5 ${subText}`}>{t.speakSub}</p>

            <button onClick={toggleRecording} className={`w-36 h-36 rounded-full flex items-center justify-center border-4 border-[#F5B82E] transition-all ${isRecording ? 'scale-105 shadow-[0_0_60px_rgba(245,184,46,0.9)]' : 'shadow-[0_0_40px_rgba(245,184,46,0.5)]'}`}>
              {isRecording ? (
                <div className="flex flex-col items-center">
                  <Square className="w-12 h-12 text-[#F5B82E]" />
                  <span className="text-xs font-black text-[#F5B82E] mt-1">{10 - recordingSeconds}s</span>
                </div>
              ) : (
                <Mic className="w-20 h-20 text-[#D99B1E]" />
              )}
            </button>
            <button onClick={toggleRecording} className={`mt-4 px-8 py-2.5 rounded-full border border-[#F5B82E]/70 font-bold text-sm ${isDark ? 'bg-[#12100B] text-white' : 'bg-white text-[#1A160E]'}`}>
              {isRecording ? t.stopAndAnalyze : t.tapToRecord}
            </button>

            {transcript && (
              <div className="mt-3 px-4 py-2 rounded-xl bg-[#F5B82E]/15 border border-[#F5B82E]/40 text-xs font-bold text-[#D99B1E]">
                {t.listening} "{transcript}"
              </div>
            )}

            <button onClick={() => setShowPlansModal(true)} className="mt-2.5 text-[11px] font-bold text-[#D99B1E] hover:underline">
              {isUnlimitedVip ? `👑 ${activePlanName} • مفتوح ∞` : `${voiceCredits} فويس متبقي`}
            </button>

            <div className={`w-full mt-4 flex items-center gap-2 border rounded-2xl px-3 py-2 ${isDark ? 'bg-[#111111] border-[#F5B82E]/30' : 'bg-white border-[#D99B1E]/40'}`}>
              <input type="text" value={manualPrompt} onChange={(e) => setManualPrompt(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (parseCommandWithAI(manualPrompt), setManualPrompt(''))} placeholder={t.quickInputPlaceholder} className="flex-1 bg-transparent text-xs focus:outline-none" />
              <button onClick={() => { parseCommandWithAI(manualPrompt); setManualPrompt(''); }} className="p-2 rounded-xl bg-[#F5B82E] text-black"><Send className="w-4 h-4" /></button>
            </div>

            {aiPreview && (
              <div className={`w-full mt-4 p-4 rounded-2xl border-2 border-[#F5B82E] text-right ${isDark ? 'bg-[#14110A]' : 'bg-white'}`}>
                <div className="flex justify-between mb-2">
                  <span className="text-xs font-black text-[#D99B1E]">{aiPreview.kind === 'appointment' ? t.detectedAppt : aiPreview.kind === 'note' ? t.detectedNote : t.detectedTask} ({aiPreview.time} {aiPreview.period})</span>
                  <button onClick={() => setAiPreview(null)}><X className="w-4 h-4" /></button>
                </div>
                <input type="text" value={aiPreview.title} onChange={(e) => setAiPreview({ ...aiPreview, title: e.target.value })} className={`w-full p-2 rounded-xl border text-xs font-bold mb-2 ${inputBg}`} />
                <div className="flex gap-2">
                  <button onClick={() => confirmAiItem()} className="flex-1 py-2 rounded-xl bg-[#F5B82E] text-black font-black text-xs">{t.confirmSave}</button>
                  <button onClick={() => setAiPreview({ ...aiPreview, kind: aiPreview.kind === 'task' ? 'appointment' : 'task' })} className="px-3 py-2 rounded-xl border border-[#F5B82E]/40 text-xs text-[#D99B1E] font-bold">{t.switchType}</button>
                </div>
              </div>
            )}
          </main>
        )}

        {activeTab === 'tasks' && (
          <main className="flex-1 flex flex-col">
            <div className="text-center mb-3"><h1 className="text-3xl font-black">{t.tasksTitle}</h1></div>
            <div className={`flex items-center gap-2 border rounded-2xl px-3 py-2 mb-3 ${inputBg}`}>
              <Search className="w-4 h-4 text-[#D99B1E]" />
              <input type="text" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder={t.searchPlaceholder} className="flex-1 bg-transparent text-xs focus:outline-none" />
            </div>
            <div className={`flex items-center justify-between border rounded-full p-1 mb-4 ${pillContainer}`}>
              {[{ id: 'all', label: t.filterAll }, { id: 'today', label: t.filterToday }, { id: 'important', label: t.filterImportant }, { id: 'completed', label: t.filterCompleted }, { id: 'notes', label: t.filterNotes }].map((tab) => (
                <button key={tab.id} onClick={() => setTaskFilter(tab.id)} className={`flex-1 py-1.5 rounded-full text-[11px] font-extrabold ${taskFilter === tab.id ? 'bg-[#F5B82E] text-black' : subText}`}>{tab.label}</button>
              ))}
            </div>
            <div className="space-y-3 flex-1 overflow-y-auto pb-16">
              {taskFilter === 'notes' ? notes.map(n => (
                <div key={n.id} className={`p-3.5 rounded-2xl border ${cardSurface}`}><p className="text-sm font-bold">{n.content}</p></div>
              )) : filteredTasks.map(tk => (
                <div key={tk.id} className={`p-3.5 rounded-2xl border ${cardSurface}`}>
                  <div className="flex items-center justify-between">
                    <div><h3 className={`font-bold text-sm ${tk.completed ? 'line-through opacity-50' : ''}`}>{tk.title}</h3><span className={`text-xs ${subText}`}>{tk.dateLabel}</span></div>
                    <div className="flex items-center gap-2">
                      <button onClick={() => { setOutcomeTarget({ kind: 'task', item: tk }); setOutcomeNote(tk.outcome || ''); }} className="p-1.5 rounded-lg bg-[#F5B82E]/15 text-[#D99B1E]"><ClipboardCheck className="w-4 h-4" /></button>
                      <button onClick={() => updateDoc(doc(db, 'tasks', tk.id), { completed: !tk.completed, dateLabel: !tk.completed ? t.completedBadge : t.filterToday })} className={`w-7 h-7 rounded-lg flex items-center justify-center ${tk.completed ? 'bg-[#F5B82E] text-black' : 'border-2 border-[#F5B82E]'}`}>
                        {tk.completed && <Check className="w-4 h-4" />}
                      </button>
                      <button onClick={() => deleteDoc(doc(db, 'tasks', tk.id))} className="text-red-400"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  </div>
                  {tk.outcome && <div className="mt-2 pt-2 border-t border-[#F5B82E]/20 text-[11px] text-emerald-500 font-bold">📝 {tk.outcome}</div>}
                </div>
              ))}
            </div>
            <button onClick={() => setShowAddTaskModal(true)} className="fixed bottom-24 left-6 z-20 w-16 h-16 rounded-full bg-[#F5B82E] text-black flex items-center justify-center shadow-xl"><Plus className="w-7 h-7" /></button>
          </main>
        )}

        {activeTab === 'appointments' && (
          <main className="flex-1 flex flex-col">
            <div className="text-center mb-3"><h1 className="text-3xl font-black">{t.apptsTitle}</h1></div>
            <div className="space-y-3 flex-1 overflow-y-auto pb-16">
              {appointments.map(appt => (
                <div key={appt.id} className={`p-3.5 rounded-2xl border ${cardSurface}`}>
                  <div className="flex items-center justify-between">
                    <div><h3 className="font-bold text-sm">{appt.title}</h3><p className={`text-xs ${subText}`}>{appt.location}</p></div>
                    <div className="flex items-center gap-2">
                      <div className="px-2.5 py-1 rounded-xl border border-[#F5B82E]/50 text-center"><div className="text-sm font-black text-[#D99B1E]" dir="ltr">{appt.time}</div><div className="text-[10px]">{appt.period}</div></div>
                      <button onClick={() => { setOutcomeTarget({ kind: 'appointment', item: appt }); setOutcomeNote(appt.outcome || ''); }} className="p-1.5 rounded-lg bg-[#F5B82E]/15 text-[#D99B1E]"><ClipboardCheck className="w-4 h-4" /></button>
                      <button onClick={() => deleteDoc(doc(db, 'appointments', appt.id))} className="text-red-400"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  </div>
                  {appt.outcome && <div className="mt-2 pt-2 border-t border-[#F5B82E]/20 text-[11px] text-emerald-500 font-bold">📝 {appt.outcome}</div>}
                </div>
              ))}
            </div>
            <button onClick={() => setShowAddApptModal(true)} className="fixed bottom-24 left-6 z-20 w-16 h-16 rounded-full bg-[#F5B82E] text-black flex items-center justify-center shadow-xl"><Plus className="w-7 h-7" /></button>
          </main>
        )}

        {activeTab === 'analytics' && (
          <main className="flex-1 flex flex-col">
            <div className="text-center mb-3"><h1 className="text-3xl font-black">{t.analyticsTitle}</h1><p className={`text-xs ${subText}`}>{t.analyticsSub}</p></div>
            <div className="grid grid-cols-4 gap-2 mb-4 text-center">
              <div className={`p-2.5 rounded-2xl border ${cardSurface}`}><div className="text-lg font-black">{completionRate}%</div><div className="text-[10px]">{t.completionRate}</div></div>
              <div className={`p-2.5 rounded-2xl border ${cardSurface}`}><div className="text-lg font-black">{appointments.length}</div><div className="text-[10px]">{t.apptsCount}</div></div>
              <div className={`p-2.5 rounded-2xl border ${cardSurface}`}><div className="text-lg font-black">{remainingCount}</div><div className="text-[10px]">{t.remainingTasks}</div></div>
              <div className={`p-2.5 rounded-2xl border ${cardSurface}`}><div className="text-lg font-black">{completedCount}</div><div className="text-[10px]">{t.completedTasks}</div></div>
            </div>
          </main>
        )}

        <nav className={`fixed bottom-4 left-1/2 -translate-x-1/2 w-[92%] max-w-[400px] z-30 border border-[#F5B82E]/50 rounded-3xl px-2 py-2 flex items-center justify-around shadow-xl ${isDark ? 'bg-[#12100B]/95' : 'bg-white/95'}`}>
          {[
            { id: 'home', label: t.navHome, IconComp: Home },
            { id: 'tasks', label: t.navTasks, IconComp: CheckSquare },
            { id: 'appointments', label: t.navAppts, IconComp: Calendar },
            { id: 'analytics', label: t.navAnalytics, IconComp: BarChart3 },
          ].map(({ id, label, IconComp }) => (
            <button key={id} onClick={() => setActiveTab(id)} className={`flex flex-col items-center py-1.5 px-3 rounded-2xl ${activeTab === id ? 'bg-[#F5B82E]/20 border-b-2 border-[#F5B82E] text-[#D99B1E]' : subText}`}>
              <IconComp className="w-5 h-5 mb-1" />
              <span className="text-[11px] font-bold">{label}</span>
            </button>
          ))}
        </nav>
      </div>

      {/* لوحة تحكم الأدمن */}
      {showAdminModal && isAdminUser && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
          <div className={`w-full max-w-sm border-2 border-[#F5B82E] rounded-3xl p-5 max-h-[88vh] overflow-y-auto ${modalBg}`}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-black text-base text-[#D99B1E] flex items-center gap-2"><Crown className="w-5 h-5" /> إدارة المستخدمين ({allUsersList.length})</h3>
              <button onClick={() => setShowAdminModal(false)}><X className="w-5 h-5" /></button>
            </div>

            <div className="space-y-3.5">
              {allUsersList.map((u) => {
                const isNotifOn = u.notificationsEnabled !== false;
                const currentCredits = Number(u.voiceCredits ?? 100);
                return (
                  <div key={u.uid} className={`p-3.5 rounded-2xl border border-[#F5B82E]/45 space-y-3 ${isDark ? 'bg-black/45' : 'bg-[#FAF7F0]'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-black text-sm truncate">{u.displayName || u.email?.split('@')[0] || 'User'}</div>
                        <div className={`text-[10px] truncate ${subText}`} dir="ltr">{u.email || u.uid}</div>
                      </div>
                      <button
                        onClick={() => adminToggleUserNotifs(u.uid, isNotifOn)}
                        className={`w-10 h-10 rounded-xl flex items-center justify-center border shrink-0 transition ${
                          isNotifOn
                            ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-500'
                            : 'bg-red-500/15 border-red-500/50 text-red-500'
                        }`}
                      >
                        {isNotifOn ? <Bell className="w-5 h-5" /> : <BellOff className="w-5 h-5" />}
                      </button>
                    </div>

                    <div className={`flex items-center justify-between px-4 py-2 rounded-2xl border border-[#F5B82E]/40 ${isDark ? 'bg-[#12100B]' : 'bg-white'}`}>
                      <button
                        onClick={() => adminAdjustCreditsByOne(u.uid, currentCredits, 1)}
                        className="w-9 h-9 rounded-xl bg-[#F5B82E] text-black font-black text-xl flex items-center justify-center active:scale-95 transition"
                      >
                        +
                      </button>
                      <div className="text-center">
                        <span className="text-xl font-black text-[#D99B1E]" dir="ltr">{currentCredits}</span>
                        <span className={`block text-[10px] ${subText}`}>فويس</span>
                      </div>
                      <button
                        onClick={() => adminAdjustCreditsByOne(u.uid, currentCredits, -1)}
                        className="w-9 h-9 rounded-xl border-2 border-[#F5B82E] text-[#D99B1E] font-black text-xl flex items-center justify-center active:scale-95 transition"
                      >
                        -
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min="1"
                        placeholder="20"
                        value={giftInputs[u.uid] ?? ''}
                        onChange={(e) => setGiftInputs({ ...giftInputs, [u.uid]: e.target.value })}
                        className={`w-20 p-2 rounded-xl border text-xs font-black text-center ${inputBg}`}
                      />
                      <button
                        onClick={() => adminSendGift(u.uid, currentCredits)}
                        className="flex-1 py-2 px-3 rounded-xl bg-gradient-to-l from-[#FFE066] to-[#F5B82E] text-black font-black text-xs"
                      >
                        🎁 إرسال هدية
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* نافذة الباقات */}
      {showPlansModal && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
          <div className={`w-full max-w-sm border-2 border-[#F5B82E] rounded-3xl p-5 max-h-[88vh] overflow-y-auto ${modalBg}`}>
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-black text-lg text-[#D99B1E] flex items-center gap-2"><Crown className="w-5 h-5" /> {t.plansTitle}</h3>
              <button onClick={() => setShowPlansModal(false)}><X className="w-5 h-5" /></button>
            </div>
            <div className={`p-3 rounded-2xl border border-[#F5B82E]/35 mb-3 ${isDark ? 'bg-black/40' : 'bg-[#FAF7F0]'}`}>
              <div className="flex items-center justify-between text-xs">
                <span className="font-black">{activePlanName}</span>
                <span className="font-black text-emerald-500">{isUnlimitedVip ? 'مفتوح بلا حدود ∞' : `${voiceCredits} فويس`}</span>
              </div>
            </div>

            {!isUnlimitedVip && (
              <div className="p-3 rounded-2xl border border-[#F5B82E]/50 mb-3 flex items-center justify-between">
                <span className="text-xs font-bold">مكافأة مجانية (+10 فويسات)</span>
                <button onClick={() => { setShowAdModal(true); setAdSecondsLeft(5); setAdReadyToClaim(false); }} className="px-3 py-1.5 rounded-xl bg-[#F5B82E] text-black font-black text-xs">شاهد +10</button>
              </div>
            )}

            {pendingOrderTier ? (
              <div className="p-3 rounded-2xl border border-[#F5B82E] space-y-2.5 mb-3">
                <div className="font-black text-xs text-[#D99B1E]">{pendingOrderTier.name} — {pendingOrderTier.price}</div>
                <a href="https://ipn.eg/S/t3lmdynk/instapay/2HDxe6" target="_blank" rel="noreferrer" className="block text-center py-2 px-3 rounded-xl bg-[#F5B82E]/20 border border-[#F5B82E] text-[11px] font-black text-[#D99B1E]" dir="ltr">
                  💳 افتح رابط الدفع InstaPay الآن ↗
                </a>
                <button onClick={async () => {
                  const isVip = pendingOrderTier.id === 'annual_vip';
                  const addedCredits = pendingOrderTier.id === 'monthly' ? 500 : pendingOrderTier.id === 'semiannual' ? 3500 : 999999;
                  await saveUserField({
                    activePlanName: pendingOrderTier.name,
                    isUnlimitedVip: isVip,
                    voiceCredits: isVip ? 999999 : Number(voiceCredits || 0) + addedCredits
                  });
                  setPendingOrderTier(null);
                  setShowPlansModal(false);
                  showNotification(`🎉 تم الدفع وتفعيل ${pendingOrderTier.name} تلقائياً!`);
                }} className="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-black text-xs">
                  تم الدفع — تفعيل الباقة تلقائياً ✅
                </button>
                <button onClick={() => setPendingOrderTier(null)} className="w-full text-xs text-center pt-1">رجوع</button>
              </div>
            ) : (
              <div className="space-y-2 mb-3">
                {[
                  { id: 'monthly', name: 'الباقة الشهرية', price: '20 ج.م', desc: '500 فويس شهرياً' },
                  { id: 'semiannual', name: 'باقة 6 شهور', price: '90 ج.م', desc: '3500 فويس • توفير 25%' },
                  { id: 'annual_vip', name: 'الباقة السنوية VIP', price: '150 ج.م', desc: 'مفتوح بلا حدود ∞' }
                ].map((p) => (
                  <div key={p.id} className="p-3 rounded-2xl border border-[#F5B82E]/40 flex justify-between items-center">
                    <div>
                      <div className="text-xs font-black">{p.name}</div>
                      <div className={`text-[10px] ${subText}`}>{p.desc}</div>
                    </div>
                    <button onClick={() => setPendingOrderTier(p)} className="px-3 py-1.5 rounded-xl bg-[#F5B82E] text-black font-black text-xs">{p.price}</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* نافذة الإعلان (+10 فويسات) */}
      {showAdModal && (
        <div className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-4">
          <div className={`w-full max-w-sm border-2 border-[#F5B82E] rounded-3xl p-6 text-center ${modalBg}`}>
            <h3 className="font-black text-lg text-[#D99B1E] mb-3">إعلان المكافأة (+10 فويسات)</h3>
            {adReadyToClaim ? (
              <button onClick={async () => { await saveUserField({ voiceCredits: Number(voiceCredits || 0) + 10 }); setShowAdModal(false); showNotification('🎉 تمت إضافة +10 فويسات!'); }} className="w-full py-3 rounded-xl bg-[#F5B82E] text-black font-black text-sm">استلام +10 فويسات</button>
            ) : (
              <div className="text-base font-black">⏳ {adSecondsLeft}s</div>
            )}
          </div>
        </div>
      )}

      {/* نافذة الإعدادات */}
      {showSettingsModal && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
          <div className={`w-full max-w-sm border-2 border-[#F5B82E] rounded-3xl p-5 ${modalBg}`}>
            <div className="flex justify-between items-center pb-3 mb-4 border-b border-[#F5B82E]/25">
              <h3 className="font-black text-lg text-[#D99B1E]">{t.settingsTitle}</h3>
              <button onClick={() => setShowSettingsModal(false)}><X className="w-5 h-5" /></button>
            </div>
            <div className="space-y-4">
              <div>
                <div className="text-xs font-extrabold text-[#D99B1E] mb-2">{t.languageLabel}</div>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => { setLang('en'); saveUserField({ lang: 'en' }); }} className={`py-2 rounded-xl text-xs font-bold border ${lang === 'en' ? 'bg-[#F5B82E] text-black' : ''}`}>English</button>
                  <button onClick={() => { setLang('ar'); saveUserField({ lang: 'ar' }); }} className={`py-2 rounded-xl text-xs font-bold border ${lang === 'ar' ? 'bg-[#F5B82E] text-black' : ''}`}>العربية</button>
                </div>
              </div>
              <div>
                <div className="text-xs font-extrabold text-[#D99B1E] mb-2">{t.themeLabel}</div>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => { setTheme('light'); saveUserField({ theme: 'light' }); }} className={`py-2 rounded-xl text-xs font-bold border ${!isDark ? 'bg-[#F5B82E] text-black' : ''}`}>{t.lightMode}</button>
                  <button onClick={() => { setTheme('dark'); saveUserField({ theme: 'dark' }); }} className={`py-2 rounded-xl text-xs font-bold border ${isDark ? 'bg-[#F5B82E] text-black' : ''}`}>{t.darkMode}</button>
                </div>
              </div>
              <div className={`p-3 rounded-2xl border border-[#F5B82E]/35 ${isDark ? 'bg-black/40' : 'bg-[#FAF7F0]'}`}>
                <div className="flex justify-between items-center mb-1">
                  <span className="text-xs font-extrabold text-[#D99B1E]">{t.prayerTimesLabel}</span>
                  <input type="checkbox" checked={prayerEnabled} onChange={(e) => { setPrayerEnabled(e.target.checked); saveUserField({ prayerEnabled: e.target.checked }); }} />
                </div>
                {prayerEnabled && (
                  <select value={prayerCity} onChange={(e) => { setPrayerCity(e.target.value); saveUserField({ prayerCity: e.target.value }); }} className={`w-full mt-2 p-2 rounded-xl border text-xs font-bold ${inputBg}`}>
                    {Object.keys(CITY_PRAYER_TIMES).map(city => <option key={city} value={city}>{city}</option>)}
                  </select>
                )}
              </div>
            </div>
            <button onClick={() => setShowSettingsModal(false)} className="w-full mt-4 py-3 rounded-xl bg-[#F5B82E] text-black font-black text-sm">{t.confirmSave}</button>
          </div>
        </div>
      )}

      {/* إضافة مهمة */}
      {showAddTaskModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <form onSubmit={handleAddTaskSubmit} className={`w-full max-w-sm border rounded-3xl p-5 ${modalBg}`}>
            <div className="flex justify-between mb-4"><h3 className="font-black text-lg text-[#D99B1E]">{t.addTaskBtn}</h3><button type="button" onClick={() => setShowAddTaskModal(false)}><X className="w-5 h-5" /></button></div>
            <input type="text" required value={newTaskTitle} onChange={(e) => setNewTaskTitle(e.target.value)} placeholder="عنوان المهمة..." className={`w-full p-3 rounded-xl border text-sm mb-3 ${inputBg}`} />
            <label className="flex items-center gap-2 text-xs mb-4">
              <input type="checkbox" checked={newTaskImportant} onChange={(e) => setNewTaskImportant(e.target.checked)} />
              <span>{t.filterImportant}</span>
            </label>
            <button type="submit" className="w-full py-3 rounded-xl bg-[#F5B82E] text-black font-black text-sm">{t.confirmSave}</button>
          </form>
        </div>
      )}

      {/* إضافة موعد */}
      {showAddApptModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <form onSubmit={handleAddApptSubmit} className={`w-full max-w-sm border rounded-3xl p-5 ${modalBg}`}>
            <div className="flex justify-between mb-4"><h3 className="font-black text-lg text-[#D99B1E]">{t.addApptBtn}</h3><button type="button" onClick={() => setShowAddApptModal(false)}><X className="w-5 h-5" /></button></div>
            <input type="text" required value={newApptTitle} onChange={(e) => setNewApptTitle(e.target.value)} placeholder="عنوان الموعد..." className={`w-full p-3 rounded-xl border text-sm mb-3 ${inputBg}`} />
            <div className="grid grid-cols-2 gap-2 mb-4">
              <input type="time" required value={newApptTime24} onChange={(e) => setNewApptTime24(e.target.value)} className={`p-3 rounded-xl border text-sm ${inputBg}`} />
              <input type="text" value={newApptLocation} onChange={(e) => setNewApptLocation(e.target.value)} placeholder="المكان..." className={`p-3 rounded-xl border text-sm ${inputBg}`} />
            </div>
            <button type="submit" className="w-full py-3 rounded-xl bg-[#F5B82E] text-black font-black text-sm">{t.confirmSave}</button>
          </form>
        </div>
      )}

      {/* تسجيل نتيجة الزيارة */}
      {outcomeTarget && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
          <form onSubmit={handleSaveVisitOutcome} className={`w-full max-w-sm border rounded-3xl p-5 ${modalBg}`}>
            <div className="flex justify-between mb-3"><h3 className="font-black text-base text-[#D99B1E]">{t.visitOutcomeLabel}</h3><button type="button" onClick={() => setOutcomeTarget(null)}><X className="w-5 h-5" /></button></div>
            <textarea rows={3} required value={outcomeNote} onChange={(e) => setOutcomeNote(e.target.value)} placeholder="ملخص الزيارة..." className={`w-full p-3 rounded-xl border text-xs mb-3 ${inputBg}`} />
            <label className="flex items-center gap-2 text-xs mb-4">
              <input type="checkbox" checked={createFollowUp} onChange={(e) => setCreateFollowUp(e.target.checked)} />
              <span>إنشاء مهمة متابعة تلقائية لغداً</span>
            </label>
            <button type="submit" className="w-full py-3 rounded-xl bg-[#F5B82E] text-black font-black text-sm">{t.confirmSave}</button>
          </form>
        </div>
      )}

      {/* تعارض الصلاة */}
      {prayerConflict && (
        <div className="fixed inset-0 z-[70] bg-black/90 flex items-center justify-center p-4">
          <div className={`w-full max-w-sm border-2 border-[#F5B82E] rounded-3xl p-5 text-center ${modalBg}`}>
            <h3 className="font-black text-base text-[#D99B1E] mb-2">🕌 تنبيه تعارض مع صلاة {prayerConflict.prayer.nameAr}</h3>
            <p className="text-xs mb-4">ترحيل الموعد إلى {prayerConflict.suggestedTime24}؟</p>
            <button onClick={() => { const { suggestedTime24, source } = prayerConflict; setPrayerConflict(null); if (source === 'ai') confirmAiItem(suggestedTime24); else handleAddApptSubmit(null, suggestedTime24); }} className="w-full py-3 rounded-xl bg-[#F5B82E] text-black font-black text-xs mb-2">✅ ترحيل إلى {prayerConflict.suggestedTime24}</button>
            <button onClick={() => { const { source } = prayerConflict; setPrayerConflict(null); if (source === 'ai') confirmAiItem(aiPreview?.time24); else handleAddApptSubmit(null, newApptTime24); }} className="w-full py-2 rounded-xl border border-[#F5B82E]/40 text-xs">الإبقاء على الموعد</button>
          </div>
        </div>
      )}
    </div>
  );
}