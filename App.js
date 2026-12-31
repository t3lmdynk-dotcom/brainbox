import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet, Text, View, TouchableOpacity, TextInput, Image,
  ScrollView, Modal, SafeAreaView, StatusBar, I18nManager, Animated, Dimensions
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as Notifications from 'expo-notifications';
import * as WebBrowser from 'expo-web-browser';
import * as Google from 'expo-auth-session/providers/google';
import Constants from 'expo-constants';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, signOut, sendPasswordResetEmail,
  GoogleAuthProvider, signInWithCredential
} from 'firebase/auth';
import { analyzeCommand as parseCommand } from './commandParser';
import {
  getFirestore, collection, addDoc, updateDoc, deleteDoc, doc, setDoc,
  query, where, onSnapshot, serverTimestamp
} from 'firebase/firestore';

I18nManager.allowRTL(true);
WebBrowser.maybeCompleteAuthSession();

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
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
const auth = getAuth(app);
const db = getFirestore(app);
const ADMIN_EMAIL = 't3lmdynk@gmail.com';
const GOLD = '#F5B82E';
const GOLD_DARK = '#D99B1E';
const extra = (Constants.expoConfig && Constants.expoConfig.extra) || {};
const GOOGLE_ANDROID_CLIENT_ID = extra.googleAndroidClientId || '';
const GOOGLE_WEB_CLIENT_ID = extra.googleWebClientId || '';
const GOOGLE_CONFIGURED = Boolean(GOOGLE_ANDROID_CLIENT_ID || GOOGLE_WEB_CLIENT_ID);

function LogoName({ size = 34, fontSize = 20 }) {
  return (
    <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 8 }}>
      <Image source={require('./assets/icon.png')} style={{ width: size, height: size, borderRadius: size / 2 }} />
      <Text style={{ fontSize, fontWeight: '900' }}>
        <Text style={{ color: '#FFFFFF' }}>Brain</Text>
        <Text style={{ color: GOLD }}>Box</Text>
      </Text>
    </View>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSignUp, setIsSignUp] = useState(false);
  const [authError, setAuthError] = useState('');

  const [isDark, setIsDark] = useState(true);
  const [activeTab, setActiveTab] = useState('home');
  const [showDrawer, setShowDrawer] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [taskSearch, setTaskSearch] = useState('');
  const [taskFilter, setTaskFilter] = useState('all');
  const [language, setLanguage] = useState('ar');
  const [prayerAlerts, setPrayerAlerts] = useState(true);

  const [isAdmin, setIsAdmin] = useState(false);
  const [isVip, setIsVip] = useState(false);
  const [credits, setCredits] = useState(100);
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

  const [googleRequest, googleResponse, googlePrompt] = Google.useIdTokenAuthRequest({
    androidClientId: GOOGLE_ANDROID_CLIENT_ID || 'GOOGLE_CLIENT_ID_NOT_CONFIGURED',
    webClientId: GOOGLE_WEB_CLIENT_ID || 'GOOGLE_CLIENT_ID_NOT_CONFIGURED',
    redirectUri: 'https://auth.expo.io/@capslock1110s-team/brainbox-cfjou13i1ccmqurszylv',
  });

  useEffect(() => {
    if (!googleResponse) return;
    if (googleResponse.type === 'success') {
      const idToken = googleResponse.params && googleResponse.params.id_token;
      if (idToken) {
        const credential = GoogleAuthProvider.credential(idToken);
        signInWithCredential(auth, credential).catch((e) => setAuthError(arabicAuthError(e)));
      } else {
        setAuthError('دخول جوجل ما كملش، حاول تاني.');
      }
    } else if (googleResponse.type === 'error') {
      setAuthError('دخول جوجل ما كملش، حاول تاني.');
    }
  }, [googleResponse]);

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
    Notifications.requestPermissionsAsync().catch(() => {});
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!user) return;
    const owner = user.email?.toLowerCase() === ADMIN_EMAIL;
    const uRef = doc(db, 'users', user.uid);
    const unsubUser = onSnapshot(uRef, (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        const adm = owner || d.role === 'admin';
        setIsAdmin(adm);
        setIsVip(adm || Boolean(d.isUnlimitedVip));
        if (typeof d.voiceCredits === 'number') setCredits(d.voiceCredits);
        if (typeof d.notificationsEnabled === 'boolean') setNotifsEnabled(d.notificationsEnabled);
        if (d.pendingGift > 0) setGiftAmount(d.pendingGift);
      } else {
        setIsAdmin(owner);
        setIsVip(owner);
        setDoc(uRef, {
          email: user.email || '',
          displayName: user.displayName || user.email?.split('@')[0] || 'User',
          role: owner ? 'admin' : 'user',
          isUnlimitedVip: owner,
          voiceCredits: 100,
          notificationsEnabled: true,
          pendingGift: 0,
          createdAt: serverTimestamp()
        }, { merge: true });
      }
    });
    let unsubAll = () => {};
    if (owner) {
      unsubAll = onSnapshot(collection(db, 'users'), (s) => {
        setAllUsers(s.docs.map(d => ({ uid: d.id, ...d.data() })));
      });
    }
    const unsubT = onSnapshot(query(collection(db, 'tasks'), where('uid', '==', user.uid)), (s) => {
      setTasks(s.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    const unsubA = onSnapshot(query(collection(db, 'appointments'), where('uid', '==', user.uid)), (s) => {
      setAppointments(s.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return () => { unsubUser(); unsubAll(); unsubT(); unsubA(); };
  }, [user]);

  const arabicAuthError = (e) => {
    const code = e && e.code ? e.code : '';
    if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) return 'الإيميل أو كلمة المرور غلط، راجعهم وحاول تاني.';
    if (code.includes('email-already-in-use')) return 'الإيميل ده مسجل قبل كده، سجل دخول بدل إنشاء حساب.';
    if (code.includes('weak-password')) return 'كلمة المرور ضعيفة، خليها 6 حروف أو أكتر.';
    if (code.includes('invalid-email')) return 'صيغة الإيميل مش صح.';
    if (code.includes('network')) return 'مشكلة في الاتصال بالإنترنت، حاول تاني.';
    if (code.includes('too-many-requests')) return 'محاولات كتير، استنى شوية وحاول تاني.';
    if (code.includes('account-exists-with-different-credential')) return 'الحساب ده مسجل بطريقة دخول تانية، ادخل بالإيميل وكلمة المرور.';
    return 'حصلت مشكلة، حاول تاني.';
  };

  const handleAuth = async () => {
    setAuthError('');
    try {
      if (isSignUp) await createUserWithEmailAndPassword(auth, email.trim(), password);
      else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (e) { setAuthError(arabicAuthError(e)); }
  };

  const handleGoogle = async () => {
    setAuthError('');
    if (!GOOGLE_CONFIGURED) {
      setAuthError('دخول جوجل لسه محتاج إعداد من الإدارة، ادخل بالإيميل دلوقتي.');
      return;
    }
    try { await googlePrompt(); } catch (e) { setAuthError('دخول جوجل ما كملش، حاول تاني.'); }
  };

  const handleForgotPassword = async () => {
    setAuthError('');
    if (!email.trim()) { setAuthError('اكتب إيميلك الأول وبعدين اضغط نسيت كلمة المرور.'); return; }
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setAuthError('بعتنا لك رابط تغيير كلمة المرور على إيميلك.');
    } catch (e) { setAuthError(arabicAuthError(e)); }
  };

  const toggleVoice = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isRecording) { ExpoSpeechRecognitionModule.stop(); setIsRecording(false); return; }
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) return;
    setTranscript('');
    setIsRecording(true);
    ExpoSpeechRecognitionModule.start({ lang: 'ar-EG', interimResults: true });
  };

  const analyzeCommand = (text) => {
    setNotice('');
    if (!isVip && credits <= 0) {
      setAiPreview(null);
      setNotice('خلصت الفويس المتاح. اطلب هدية من الإدارة أو رقّي باقتك عشان تكمل.');
      return;
    }
    setAiPreview(parseCommand(text));
  };

  const savePreviewItem = async () => {
    if (!aiPreview || !user) return;
    const title = (aiPreview.title || '').trim();
    if (!title) { setNotice('اكتب عنوان الأول.'); return; }
    if (!isVip && credits <= 0) { setNotice('خلصت الفويس المتاح.'); return; }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!isVip) setDoc(doc(db, 'users', user.uid), { voiceCredits: credits - 1 }, { merge: true });
    if (aiPreview.kind === 'appointment') {
      let trigger = aiPreview.triggerDate ? new Date(aiPreview.triggerDate) : new Date(Date.now() + 3600000);
      const tm = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((aiPreview.time24 || '').trim());
      if (tm) trigger.setHours(parseInt(tm[1], 10), parseInt(tm[2], 10), 0, 0);
      const time24 = `${String(trigger.getHours()).padStart(2, '0')}:${String(trigger.getMinutes()).padStart(2, '0')}`;
      const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const dayOffset = Math.max(0, Math.round((startOf(trigger) - startOf(new Date())) / 86400000));
      await addDoc(collection(db, 'appointments'), {
        uid: user.uid, title, time24, time: time24,
        period: trigger.getHours() < 12 ? 'صباحًا' : 'مساءً',
        location: '', dayOffset, createdAt: serverTimestamp()
      });
      if (notifsEnabled && trigger.getTime() > Date.now()) {
        await Notifications.scheduleNotificationAsync({
          content: { title: `⏰ ${title}`, body: `موعدك الآن (${time24})`, sound: true },
          trigger,
        });
      }
      setActiveTab('appointments');
    } else {
      await addDoc(collection(db, 'tasks'), {
        uid: user.uid, title, completed: false, createdAt: serverTimestamp()
      });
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

  if (!authReady) {
    return (
      <View style={[styles.center, { flex: 1, backgroundColor: '#070707' }]}>
        <LogoName size={72} fontSize={30} />
      </View>
    );
  }

  if (!user) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: '#070707' }]}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.loginWrap} keyboardShouldPersistTaps="handled">
          <Image source={require('./assets/icon.png')} style={styles.loginLogo} resizeMode="contain" />
          <Text style={styles.loginName}>
            <Text style={{ color: '#FFFFFF' }}>Brain</Text>
            <Text style={{ color: GOLD }}>Box</Text>
          </Text>
          <Text style={styles.loginSlogan}>اتكلم وإحنا نفكّرك</Text>
          <Text style={styles.loginSub}>مساعدك الصوتي لتنظيم مهامك ومواعيدك</Text>

          <View style={styles.loginCard}>
            <Text style={styles.fieldLabel}>البريد الإلكتروني</Text>
            <View style={styles.inputRow}>
              <Ionicons name="mail-outline" size={20} color={GOLD} />
              <TextInput value={email} onChangeText={setEmail} placeholder="example@email.com"
                placeholderTextColor="#7A7264" autoCapitalize="none" keyboardType="email-address"
                style={styles.inputFlex} />
            </View>
            <Text style={styles.fieldLabel}>كلمة المرور</Text>
            <View style={styles.inputRow}>
              <Ionicons name="lock-closed-outline" size={20} color={GOLD} />
              <TextInput value={password} onChangeText={setPassword} placeholder="••••••••"
                placeholderTextColor="#7A7264" secureTextEntry={!showPassword} style={styles.inputFlex} />
              <TouchableOpacity onPress={() => setShowPassword(!showPassword)}>
                <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color={GOLD} />
              </TouchableOpacity>
            </View>
            {authError ? <Text style={styles.authError}>{authError}</Text> : null}
            <TouchableOpacity onPress={handleAuth} style={styles.goldBtn}>
              <Text style={styles.goldBtnText}>{isSignUp ? 'إنشاء حساب جديد' : 'تسجيل الدخول'}</Text>
            </TouchableOpacity>
            <View style={styles.orRow}>
              <View style={styles.orLine} /><Text style={styles.orText}>أو</Text><View style={styles.orLine} />
            </View>
            <TouchableOpacity onPress={handleGoogle} style={styles.googleBtn}>
              <Text style={styles.googleG}>G</Text>
              <Text style={styles.googleText}>المتابعة باستخدام Google</Text>
            </TouchableOpacity>
            {!isSignUp && (
              <TouchableOpacity onPress={handleForgotPassword} style={styles.linkBtn}>
                <Text style={{ color: muted, fontWeight: '700', fontSize: 13 }}>نسيت كلمة المرور؟</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={() => setIsSignUp(!isSignUp)} style={styles.linkBtn}>
              <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>
                {isSignUp ? 'لديك حساب؟ ' : 'مستخدم جديد؟ '}
                <Text style={{ color: GOLD }}>{isSignUp ? 'سجل دخول' : 'أنشئ حساب'}</Text>
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const todayAppointments = appointments.filter(a => (a.dayOffset || 0) === 0).length;
  const remainingTasks = tasks.filter(t => !t.completed).length;
  const completedTasks = tasks.filter(t => t.completed).length;
  const completionRate = tasks.length ? Math.round((completedTasks / tasks.length) * 100) : 0;
  const displayName = user.displayName || (user.email ? user.email.split('@')[0] : '');

  const filteredTasks = [...tasks]
    .sort((a, b) => ((b.createdAt && b.createdAt.seconds) || 0) - ((a.createdAt && a.createdAt.seconds) || 0))
    .filter(t => !taskSearch.trim() || String(t.title || '').includes(taskSearch.trim()))
    .filter(t => {
      if (taskFilter === 'done') return t.completed;
      if (taskFilter === 'important') return /مهم|عاجل|ضروري/.test(String(t.title || ''));
      if (taskFilter === 'today') {
        const s = t.createdAt && t.createdAt.seconds;
        if (!s) return false;
        const d = new Date(s * 1000); const now = new Date();
        return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      }
      return true;
    });

  const drawerItems = [
    { id: 'tasks', label: 'مهامي', icon: 'checkbox-outline' },
    { id: 'appointments', label: 'مواعيدي', icon: 'calendar-outline' },
    { id: 'account', label: 'الحساب والباقات', icon: 'card-outline' },
    { id: 'settings', label: 'الإعدادات', icon: 'settings-outline' },
  ];

  const screenTitle = { home: 'تحدث الآن', tasks: 'مهامي', appointments: 'مواعيدي', analysis: 'تحليل الأداء', account: 'الحساب والباقات', settings: 'الإعدادات' }[activeTab];

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      <View style={styles.header}>
        <TouchableOpacity onPress={() => setShowDrawer(true)} style={styles.iconBtn}>
          <Ionicons name="menu" size={26} color={GOLD} />
        </TouchableOpacity>
        <View style={{flexDirection:'row-reverse',alignItems:'center',gap:8}}><Image source={require('./assets/icon.png')} style={{width:34,height:34,borderRadius:17,borderWidth:1.5,borderColor:GOLD}} /><Text style={{fontSize:22,fontWeight:'900'}}><Text style={{color:'#FFFFFF'}}>Brain</Text><Text style={{color:GOLD}}>Box</Text></Text></View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {isAdmin && (
            <TouchableOpacity onPress={() => setShowAdminModal(true)} style={styles.adminBadge}>
              <MaterialCommunityIcons name="crown" size={13} color="#000" /><Text style={{ color: '#000', fontWeight: '900', fontSize: 11 }}>Admin</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Side menu */}
      <Modal visible={showDrawer} transparent animationType="fade" onRequestClose={() => setShowDrawer(false)}>
        <View style={styles.drawerBackdrop}>
          <TouchableOpacity style={{ flex: 1 }} onPress={() => setShowDrawer(false)} />
          <View style={styles.drawer}>
            <View style={styles.drawerHead}>
              <View style={{ flex: 1 }}>
                <Text style={styles.drawerGreeting}>أهلاً، {displayName}</Text>
                {!!user.email && <Text style={styles.drawerEmail}>{user.email}</Text>}
              </View>
              <TouchableOpacity onPress={() => setShowDrawer(false)} style={styles.drawerClose}>
                <Ionicons name="close" size={24} color={GOLD} />
              </TouchableOpacity>
            </View>
            <View style={styles.drawerDivider} />
            {isAdmin && (
              <TouchableOpacity
                style={[styles.drawerItem, styles.drawerItemAdmin]}
                onPress={() => { setShowDrawer(false); setShowAdminModal(true); }}>
                <MaterialCommunityIcons name="crown" size={23} color={GOLD} />
                <Text style={[styles.drawerItemText, { color: GOLD }]}>إدارة المستخدمين</Text>
              </TouchableOpacity>
            )}
            {drawerItems.map(item => (
              <TouchableOpacity key={item.id}
                style={[styles.drawerItem, activeTab === item.id && styles.drawerItemActive]}
                onPress={() => { setActiveTab(item.id); setShowDrawer(false); }}>
                <Ionicons name={item.icon} size={22} color={GOLD} />
                <Text style={[styles.drawerItemText, activeTab === item.id && { color: GOLD }]}>{item.label}</Text>
              </TouchableOpacity>
            ))}
            <View style={{ flex: 1 }} />
            <View style={styles.drawerDivider} />
            <TouchableOpacity style={styles.drawerItem} onPress={() => { setShowDrawer(false); signOut(auth); }}>
              <Ionicons name="log-out-outline" size={22} color="#EF4444" />
              <Text style={[styles.drawerItemText, { color: '#EF4444' }]}>تسجيل خروج</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Gift modal */}
      <Modal visible={giftAmount > 0} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.card, { backgroundColor: card, padding: 24, alignItems: 'center' }]}>
            <Text style={{ fontSize: 40, marginBottom: 8 }}>🎁</Text>
            <Text style={{ color: GOLD_DARK, fontSize: 18, fontWeight: '900', textAlign: 'center', marginBottom: 16 }}>
              مبروك! جالك {giftAmount} فويس هدية إضافية من التطبيق 🎉
            </Text>
            <TouchableOpacity onPress={() => { setGiftAmount(0); setDoc(doc(db, 'users', user.uid), { pendingGift: 0 }, { merge: true }); }} style={[styles.goldBtn, { width: '100%' }]}>
              <Text style={styles.goldBtnText}>استلام الهدية ✨</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {activeTab === 'home' && (
        <ScrollView contentContainerStyle={styles.homeWrap} keyboardShouldPersistTaps="handled">
          <View style={styles.summaryCapsule}>
            <Ionicons name="calendar" size={16} color="#F472B6" />
            <Text style={styles.summaryText}>لديك {todayAppointments} مواعيد اليوم • {remainingTasks} مهام متبقية</Text>
          </View>
          <Text style={[styles.mainTitle, { color: fg }]}>تحدث الآن</Text>
          <Text style={[styles.hintText, { color: muted }]}>سجل فكرتك أو نتيجة زيارتك خلال 10 ثوانٍ</Text>
          <Text style={[styles.hintText, { color: muted, marginTop: 2 }]}>وسنحوّلها إلى مهمة أو موعد أو متابعة عميل</Text>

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
            <Text style={styles.recordText}>{isRecording ? 'بيسمعك... اضغط للإيقاف' : 'اضغط للتسجيل'}</Text>
          </View>
          {(isAdmin || isVip) && (
            <View style={{flexDirection:'row-reverse',alignItems:'center',gap:5,marginTop:10}}>
              <MaterialCommunityIcons name="crown" size={14} color={GOLD} />
              <Text style={styles.vipLine}>{isAdmin ? 'Admin VIP Unlimited • مفتوح ∞' : 'VIP Unlimited • مفتوح ∞'}</Text>
            </View>
          )}

          {transcript ? <Text style={styles.transcript}>"{transcript}"</Text> : null}
          {notice ? <Text style={styles.notice}>{notice}</Text> : null}

          {aiPreview && (
            <View style={[styles.card, { backgroundColor: card, width: '100%', marginTop: 16, padding: 14 }]}>
              <Text style={{ color: GOLD, fontWeight: '900', marginBottom: 8, textAlign: 'right' }}>
                {aiPreview.kind === 'appointment' ? `📅 موعد ${aiPreview.dateLabel || ''}` : '✅ مهمة'}
              </Text>
              <TextInput value={aiPreview.title} onChangeText={(v) => setAiPreview({ ...aiPreview, title: v })}
                placeholder="العنوان" placeholderTextColor="#7A7264"
                style={[styles.input, { color: fg, textAlign: 'right' }]} />
              {aiPreview.kind === 'appointment' && (
                <TextInput value={aiPreview.time24} onChangeText={(v) => setAiPreview({ ...aiPreview, time24: v })}
                  placeholder="الوقت 17:30" placeholderTextColor="#7A7264" keyboardType="numbers-and-punctuation"
                  style={[styles.input, { color: fg, textAlign: 'center' }]} />
              )}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity onPress={() => { setAiPreview(null); setTranscript(''); }}
                  style={[styles.goldBtn, { flex: 1, backgroundColor: 'rgba(239,68,68,0.13)' }]}>
                  <Text style={[styles.goldBtnText, { color: '#EF4444' }]}>إلغاء</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={savePreviewItem} style={[styles.goldBtn, { flex: 2 }]}>
                  <Text style={styles.goldBtnText}>تأكيد وحفظ</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          <View style={[styles.quickRow, { backgroundColor: card }]}>
            <TextInput value={manualText} onChangeText={setManualText}
              placeholder="اكتب فكرتك (مثال: فكرني كمان ساعة عندي متابعة)" placeholderTextColor="#7A7264"
              style={{ flex: 1, color: fg, textAlign: 'right', fontSize: 14 }} />
            <TouchableOpacity onPress={() => { if (manualText.trim()) { analyzeCommand(manualText); setManualText(''); } }}
              style={styles.sendBtn}>
              <Ionicons name="paper-plane" size={17} color="#000" />
            </TouchableOpacity>
          </View>
        </ScrollView>
      )}

      {activeTab === 'tasks' && (
        <View style={{ flex: 1, padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg }]}>مهامي</Text>
          <View style={[styles.quickRow, { backgroundColor: card, marginTop: 0, marginBottom: 12 }]}>
            <Ionicons name="search" size={18} color={GOLD} />
            <TextInput value={taskSearch} onChangeText={setTaskSearch}
              placeholder="ابحث عن مهمة أو ملاحظة..." placeholderTextColor="#7A7264"
              style={{ flex: 1, color: fg, textAlign: 'right', fontSize: 14, marginHorizontal: 8 }} />
          </View>
          <View style={styles.filterRow}>
            {[
              { id: 'all', label: 'الكل' }, { id: 'today', label: 'اليوم' },
              { id: 'important', label: 'مهم' }, { id: 'done', label: 'منجز' },
              { id: 'notes', label: 'ملاحظات' },
            ].map(f => (
              <TouchableOpacity key={f.id} onPress={() => setTaskFilter(f.id)}
                style={[styles.filterChip, taskFilter === f.id && styles.filterChipActive]}>
                <Text style={{ color: taskFilter === f.id ? '#000' : muted, fontWeight: '800', fontSize: 12 }}>{f.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <ScrollView>
            {filteredTasks.length === 0 && (
              <Text style={[styles.emptyText, { color: muted }]}>لا توجد مهام هنا بعد.</Text>
            )}
            {filteredTasks.map(tk => (
              <View key={tk.id} style={[styles.card, styles.listCard, { backgroundColor: card }]}>
                <TouchableOpacity onPress={() => deleteDoc(doc(db, 'tasks', tk.id))}>
                  <Ionicons name="trash-outline" size={20} color="#EF4444" />
                </TouchableOpacity>
                <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: 'right', marginHorizontal: 10, fontSize: 15, textDecorationLine: tk.completed ? 'line-through' : 'none' }}>{tk.title}</Text>
                <TouchableOpacity onPress={() => updateDoc(doc(db, 'tasks', tk.id), { completed: !tk.completed })}>
                  <Ionicons name={tk.completed ? 'checkbox' : 'square-outline'} size={26} color={GOLD} />
                </TouchableOpacity>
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
          <Text style={[styles.screenTitle, { color: fg }]}>مواعيدي</Text>
          <ScrollView>
            {appointments.length === 0 && (
              <Text style={[styles.emptyText, { color: muted }]}>لا توجد مواعيد بعد.</Text>
            )}
            {[...appointments]
              .sort((a, b) => ((a.dayOffset || 0) - (b.dayOffset || 0)) || String(a.time24).localeCompare(String(b.time24)))
              .map(ap => (
                <View key={ap.id} style={[styles.card, styles.listCard, { backgroundColor: card }]}>
                  <TouchableOpacity onPress={() => deleteDoc(doc(db, 'appointments', ap.id))}>
                    <Ionicons name="trash-outline" size={20} color="#EF4444" />
                  </TouchableOpacity>
                  <View style={{ flex: 1, alignItems: 'flex-end', marginHorizontal: 10 }}>
                    <Text style={{ color: fg, fontWeight: '800', fontSize: 15 }}>{ap.title}</Text>
                    <Text style={{ color: GOLD, fontWeight: '900', marginTop: 4, fontSize: 13 }}>
                      ⏰ {ap.dayOffset === 1 ? 'بكرة' : ap.dayOffset === 2 ? 'بعد بكرة' : ap.dayOffset > 2 ? `بعد ${ap.dayOffset} أيام` : 'النهاردة'} {ap.time24} {ap.period || ''}
                    </Text>
                  </View>
                  <Ionicons name="notifications-outline" size={22} color={GOLD} />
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
          <Text style={[styles.screenTitle, { color: fg }]}>تحليل الأداء</Text>
          <View style={[styles.card, { backgroundColor: card, padding: 20, alignItems: 'center', marginBottom: 14 }]}>
            <Text style={{ color: GOLD, fontSize: 44, fontWeight: '900' }}>{completionRate}%</Text>
            <Text style={{ color: muted, fontWeight: '700', marginTop: 4 }}>معدل الإنجاز</Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${completionRate}%` }]} />
            </View>
          </View>
          <View style={styles.statsGrid}>
            {[
              { label: 'موعد / زيارة', value: appointments.length, icon: 'calendar-outline' },
              { label: 'مهام متبقية', value: remainingTasks, icon: 'list-outline' },
              { label: 'مهام مكتملة', value: completedTasks, icon: 'checkmark-done-outline' },
              { label: 'مواعيد اليوم', value: todayAppointments, icon: 'time-outline' },
            ].map(s => (
              <View key={s.label} style={[styles.card, styles.statCard, { backgroundColor: card }]}>
                <Ionicons name={s.icon} size={24} color={GOLD} />
                <Text style={{ color: fg, fontSize: 26, fontWeight: '900', marginTop: 6 }}>{s.value}</Text>
                <Text style={{ color: muted, fontWeight: '700', fontSize: 12, marginTop: 2 }}>{s.label}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
      )}

      {activeTab === 'account' && (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg }]}>الحساب والباقات</Text>
          <View style={[styles.card, { backgroundColor: card, padding: 20, marginBottom: 14 }]}>
            <Text style={{ color: fg, fontSize: 20, fontWeight: '900', textAlign: 'right' }}>{displayName}</Text>
            {!!user.email && (
              <Text style={{ color: muted, fontSize: 13, fontWeight: '700', textAlign: 'right', marginTop: 5 }}>{user.email}</Text>
            )}
            <View style={styles.drawerDivider} />
            <View style={{ flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ color: muted, fontWeight: '800' }}>الباقة الحالية</Text>
              <Text style={{ color: GOLD, fontSize: 17, fontWeight: '900' }}>{isVip ? 'VIP Unlimited ∞' : 'الأساسية'}</Text>
            </View>
            <View style={{ flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', marginTop: 14 }}>
              <Text style={{ color: muted, fontWeight: '800' }}>رصيد الفويس</Text>
              <Text style={{ color: fg, fontSize: 17, fontWeight: '900' }}>{isVip ? 'غير محدود' : credits}</Text>
            </View>
          </View>
          <Text style={{ color: muted, fontSize: 12, lineHeight: 20, textAlign: 'right' }}>
            الباقات المدفوعة هتتفعّل قريبًا، وحسابك الحالي شغال زي ما هو.
          </Text>
        </ScrollView>
      )}

      {activeTab === 'settings' && (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <Text style={[styles.screenTitle, { color: fg }]}>الإعدادات</Text>

          <Text style={[styles.settingsLabel, { color: GOLD }]}>لغة التطبيق</Text>
          <View style={styles.optionRow}>
            {[{ id: 'ar', label: 'العربية' }, { id: 'en', label: 'English' }].map(o => (
              <TouchableOpacity key={o.id} onPress={() => setLanguage(o.id)}
                style={[styles.optionChip, { backgroundColor: card }, language === o.id && styles.optionChipActive]}>
                <Text style={{ color: language === o.id ? '#000' : fg, fontWeight: '800' }}>{o.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD }]}>مظهر التطبيق</Text>
          <View style={styles.optionRow}>
            <TouchableOpacity onPress={() => setIsDark(true)}
              style={[styles.optionChip, { backgroundColor: card }, isDark && styles.optionChipActive]}>
              <Text style={{ color: isDark ? '#000' : fg, fontWeight: '800' }}>وضع ليلي (Black & Gold)</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setIsDark(false)}
              style={[styles.optionChip, { backgroundColor: card }, !isDark && styles.optionChipActive]}>
              <Text style={{ color: !isDark ? '#000' : fg, fontWeight: '800' }}>وضع نهاري (Ivory & Gold)</Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.settingsLabel, { color: GOLD }]}>التنبيهات</Text>
          <TouchableOpacity
            onPress={() => {
              const next = !notifsEnabled;
              setNotifsEnabled(next);
              setDoc(doc(db, 'users', user.uid), { notificationsEnabled: next }, { merge: true });
            }}
            style={[styles.card, styles.listCard, { backgroundColor: card }]}>
            <Ionicons name={notifsEnabled ? 'checkbox' : 'square-outline'} size={24} color={GOLD} />
            <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: 'right', marginHorizontal: 10 }}>تنبيهات المواعيد</Text>
          </TouchableOpacity>

          <Text style={[styles.settingsLabel, { color: GOLD }]}>أوقات الصلاة والتنبيه</Text>
          <TouchableOpacity onPress={() => setPrayerAlerts(!prayerAlerts)}
            style={[styles.card, styles.listCard, { backgroundColor: card }]}>
            <Ionicons name={prayerAlerts ? 'checkbox' : 'square-outline'} size={24} color={GOLD} />
            <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: 'right', marginHorizontal: 10 }}>Cairo, Egypt</Text>
          </TouchableOpacity>

          <TouchableOpacity onPress={() => setActiveTab('home')} style={[styles.goldBtn, { marginTop: 22 }]}>
            <Text style={styles.goldBtnText}>تأكيد وحفظ</Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      {/* Admin modal */}
      <Modal visible={showAdminModal} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={[styles.card, { backgroundColor: card, width: '100%', maxHeight: '85%', padding: 18 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 }}>
              <TouchableOpacity onPress={() => setShowAdminModal(false)}><Ionicons name="close" size={24} color={fg} /></TouchableOpacity>
              <Text style={{ color: GOLD, fontWeight: '900', fontSize: 16 }}>إدارة المستخدمين ({allUsers.length})</Text>
            </View>
            <ScrollView>
              {allUsers.map(u => {
                const c = Number(u.voiceCredits ?? 100);
                const nOn = u.notificationsEnabled !== false;
                return (
                  <View key={u.uid} style={[styles.card, { backgroundColor: bg, padding: 12, marginBottom: 10 }]}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { notificationsEnabled: !nOn }, { merge: true })}
                        style={{ padding: 8, borderRadius: 10, backgroundColor: nOn ? 'rgba(16,185,129,0.13)' : 'rgba(239,68,68,0.13)' }}>
                        <Ionicons name={nOn ? 'notifications' : 'notifications-off'} size={20} color={nOn ? '#10B981' : '#EF4444'} />
                      </TouchableOpacity>
                      <Text style={{ color: fg, fontWeight: '800' }}>{u.displayName || u.email || u.uid}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { voiceCredits: Math.max(0, c - 1) }, { merge: true })} style={styles.stepBtn}>
                        <Text style={{ color: GOLD, fontWeight: '900', fontSize: 18 }}>-</Text>
                      </TouchableOpacity>
                      <Text style={{ color: GOLD, fontWeight: '900', fontSize: 16 }}>{c} توكن</Text>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { voiceCredits: c + 1 }, { merge: true })}
                        style={[styles.stepBtn, { backgroundColor: GOLD }]}>
                        <Text style={{ color: '#000', fontWeight: '900', fontSize: 18 }}>+</Text>
                      </TouchableOpacity>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity
                        onPress={() => { const amt = parseInt(giftInputs[u.uid] || '20', 10) || 20; setDoc(doc(db, 'users', u.uid), { voiceCredits: c + amt, pendingGift: amt }, { merge: true }); }}
                        style={[styles.goldBtn, { flex: 1, paddingVertical: 8 }]}>
                        <Text style={styles.goldBtnText}>إرسال هدية</Text>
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

      {/* Bottom tab bar: 4 buttons */}
      <View style={styles.tabBarWrap}><View style={[styles.tabBar, { backgroundColor: '#100E09' }]}>
        {[
          { id: 'home', label: 'الرئيسية', icon: 'home' },
          { id: 'tasks', label: 'مهامي', icon: 'checkbox' },
          { id: 'appointments', label: 'مواعيدي', icon: 'calendar' },
          { id: 'analysis', label: 'تحليل الأداء', icon: 'stats-chart' },
        ].map(tab => (
          <TouchableOpacity key={tab.id} onPress={() => setActiveTab(tab.id)} style={[styles.tabItem, activeTab === tab.id && styles.tabItemActive]}>
            <Ionicons name={tab.icon} size={22} color={activeTab === tab.id ? GOLD : '#8A8172'} />
            <Text style={{ color: activeTab === tab.id ? GOLD : '#8A8172', fontSize: 11, fontWeight: '800', marginTop: 3 }}>{tab.label}</Text>
          </TouchableOpacity>
        ))}
      </View></View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10 },
  iconBtn: { padding: 6 },
  adminBadge: { backgroundColor: GOLD, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, flexDirection: 'row', alignItems: 'center', gap: 4 },

  loginWrap: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 28 },
  loginLogo: { width: 150, height: 150, marginBottom: 2 },
  loginName: { fontSize: 38, fontWeight: '900', textAlign: 'center' },
  loginSlogan: { color: '#FFFFFF', fontSize: 24, fontWeight: '900', textAlign: 'center', marginTop: 12 },
  loginSub: { color: '#B8AE9C', fontSize: 13, textAlign: 'center', marginTop: 6, marginBottom: 22 },
  loginCard: {
    width: '100%', backgroundColor: '#100E09', borderRadius: 24, borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.4)', padding: 20,
  },
  fieldLabel: { color: '#FFFFFF', fontWeight: '800', fontSize: 13, textAlign: 'right', marginBottom: 8, marginTop: 6 },
  inputRow: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 10, borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.4)', borderRadius: 14, paddingHorizontal: 14,
    paddingVertical: 4, backgroundColor: '#171410', marginBottom: 8,
  },
  inputFlex: { flex: 1, color: '#FFFFFF', textAlign: 'right', fontSize: 14, paddingVertical: 10 },
  authError: { color: '#EF4444', fontSize: 12, fontWeight: '700', textAlign: 'right', marginVertical: 8 },
  orRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 16 },
  orLine: { flex: 1, height: 1, backgroundColor: 'rgba(245,184,46,0.3)' },
  orText: { color: '#B8AE9C', fontWeight: '700', fontSize: 12 },
  googleBtn: {
    flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'center', gap: 10,
    backgroundColor: '#FFFFFF', borderRadius: 14, paddingVertical: 13,
  },
  googleG: { color: '#4285F4', fontSize: 18, fontWeight: '900' },
  googleText: { color: '#1A160E', fontWeight: '800', fontSize: 14 },
  linkBtn: { marginTop: 14, alignItems: 'center' },

  homeWrap: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 24 },
  mainTitle: { fontSize: 32, marginTop: 22, fontWeight: '900', textAlign: 'center' },
  screenTitle: { fontSize: 24, fontWeight: '900', textAlign: 'right', marginBottom: 14 },
  subText: { fontSize: 13, textAlign: 'center', marginTop: 8 },
  hintText: { fontSize: 12, textAlign: 'center', marginTop: 6 },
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
  exampleText: { fontSize: 12, textAlign: 'center', marginTop: 26, marginBottom: 8 },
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
  goldBtnText: { color: '#000', fontWeight: '900', fontSize: 14 },
  emptyText: { textAlign: 'center', marginTop: 40, fontWeight: '700' },
  fab: {
    position: 'absolute', bottom: 18, left: 18, width: 56, height: 56, borderRadius: 28,
    backgroundColor: GOLD, alignItems: 'center', justifyContent: 'center', elevation: 8,
  },
  filterRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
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
  settingsLabel: { fontWeight: '900', fontSize: 14, textAlign: 'right', marginTop: 18, marginBottom: 10 },
  optionRow: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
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
  drawerHead: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  drawerGreeting: { color: '#FFFFFF', fontSize: 21, fontWeight: '900', textAlign: 'right', lineHeight: 29 },
  drawerEmail: { color: '#B8AE9C', fontSize: 12.5, fontWeight: '700', textAlign: 'right', marginTop: 4 },
  drawerClose: {
    width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.4)', backgroundColor: 'rgba(245,184,46,0.08)',
  },
  drawerDivider: { height: 1, backgroundColor: 'rgba(245,184,46,0.3)', marginVertical: 18 },
  drawerItem: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 14,
    paddingVertical: 13, paddingHorizontal: 12, borderRadius: 14, marginBottom: 4,
  },
  drawerItemAdmin: {
    backgroundColor: 'rgba(122,82,8,0.42)', borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.62)', marginBottom: 8,
  },
  drawerItemActive: { backgroundColor: 'rgba(245,184,46,0.14)', borderWidth: 1, borderColor: 'rgba(245,184,46,0.5)' },
  drawerItemText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },

  tabBarWrap: { alignItems: 'center', paddingBottom: 14, paddingTop: 6 },
  tabBar: {
    flexDirection: 'row', justifyContent: 'space-around', width: '92%', paddingVertical: 8, paddingHorizontal: 6,
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.55)', borderRadius: 28,
  },
  tabItem: { alignItems: 'center', flex: 1, paddingVertical: 6, borderRadius: 22 },
  tabItemActive: { backgroundColor: 'rgba(122,82,8,0.55)' },
  summaryCapsule: {
    flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'center', gap: 8, width: '70%',
    backgroundColor: '#100E09', borderWidth: 1, borderColor: 'rgba(245,184,46,0.55)',
    borderRadius: 24, paddingVertical: 10, paddingHorizontal: 14,
  },
  summaryText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '800', textAlign: 'center' },
  recordCapsule: {
    width: '45%', alignItems: 'center', backgroundColor: '#100E09', borderWidth: 1,
    borderColor: 'rgba(245,184,46,0.55)', borderRadius: 24, paddingVertical: 9, marginTop: 4,
  },
  recordText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  vipLine: { color: GOLD, fontSize: 12, fontWeight: '800' },
});

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <SafeAreaView style={[styles.container, styles.center, { backgroundColor: '#070707', padding: 24 }]}>
          <LogoName size={64} fontSize={26} />
          <Text style={{ color: '#FFFFFF', fontSize: 15, textAlign: 'center', lineHeight: 24, marginTop: 18 }}>
            حصلت مشكلة أثناء فتح التطبيق. اقفله وافتحه تاني، ولو استمرت ابعت صورة الشاشة دي للدعم.
          </Text>
          <Text style={{ color: '#8A8172', fontSize: 11, textAlign: 'center', marginTop: 14 }}>
            {String(this.state.error && this.state.error.message ? this.state.error.message : this.state.error)}
          </Text>
        </SafeAreaView>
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
