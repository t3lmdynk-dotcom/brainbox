import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet, Text, View, TouchableOpacity, TextInput,
  ScrollView, Modal, SafeAreaView, StatusBar, Vibration, I18nManager
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as Notifications from 'expo-notifications';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { initializeApp, getApps } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail } from 'firebase/auth';
import { analyzeCommand as parseEgyptianCommand, dateLabel } from './commandParser';
import { getFirestore, collection, addDoc, updateDoc, deleteDoc, doc, setDoc, query, where, onSnapshot, serverTimestamp } from 'firebase/firestore';

I18nManager.allowRTL(true);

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

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSignUp, setIsSignUp] = useState(false);
  const [authError, setAuthError] = useState('');

  const [isDark, setIsDark] = useState(false);
  const [activeTab, setActiveTab] = useState('home');
  const [tasks, setTasks] = useState([]);
  const [appointments, setAppointments] = useState([]);

  const [isAdmin, setIsAdmin] = useState(false);
  const [isVip, setIsVip] = useState(false);
  const [credits, setCredits] = useState(100);
  const [notifsEnabled, setNotifsEnabled] = useState(true);
  const [giftAmount, setGiftAmount] = useState(0);
  const [allUsers, setAllUsers] = useState([]);
  const [giftInputs, setGiftInputs] = useState({});
  const [showAdminModal, setShowAdminModal] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [manualText, setManualText] = useState('');
  const [aiPreview, setAiPreview] = useState(null);
  const [activeAlarm, setActiveAlarm] = useState(null);
  const [notice, setNotice] = useState('');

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
          displayName: user.email?.split('@')[0] || 'User',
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
    return 'حصلت مشكلة، حاول تاني.';
  };

  const handleAuth = async () => {
    setAuthError('');
    try {
      if (isSignUp) {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (e) {
      setAuthError(arabicAuthError(e));
    }
  };

  const handleForgotPassword = async () => {
    setAuthError('');
    if (!email.trim()) { setAuthError('اكتب إيميلك الأول وبعدين اضغط نسيت كلمة المرور.'); return; }
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setAuthError('بعتنا لك رابط تغيير كلمة المرور على إيميلك.');
    } catch (e) {
      setAuthError(arabicAuthError(e));
    }
  };

  const toggleVoice = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isRecording) {
      ExpoSpeechRecognitionModule.stop();
      setIsRecording(false);
      return;
    }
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
    setAiPreview(parseEgyptianCommand(text));
  };

  const savePreviewItem = async () => {
    if (!aiPreview || !user) return;
    const title = (aiPreview.title || '').trim();
    if (!title) { setNotice('اكتب عنوان الأول.'); return; }
    if (!isVip && credits <= 0) { setNotice('خلصت الفويس المتاح.'); return; }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!isVip) {
      setDoc(doc(db, 'users', user.uid), { voiceCredits: credits - 1 }, { merge: true });
    }
    if (aiPreview.kind === 'appointment') {
      let trigger = aiPreview.triggerDate ? new Date(aiPreview.triggerDate) : new Date(Date.now() + 3600000);
      const tm = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((aiPreview.time24 || '').trim());
      if (tm) trigger.setHours(parseInt(tm[1], 10), parseInt(tm[2], 10), 0, 0);
      const time24 = `${String(trigger.getHours()).padStart(2, '0')}:${String(trigger.getMinutes()).padStart(2, '0')}`;
      const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const dayOffset = Math.max(0, Math.round((startOf(trigger) - startOf(new Date())) / 86400000));
      await addDoc(collection(db, 'appointments'), {
        uid: user.uid,
        title,
        time24,
        time: time24,
        period: trigger.getHours() < 12 ? 'صباحًا' : 'مساءً',
        location: '',
        dayOffset,
        createdAt: serverTimestamp()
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
        uid: user.uid,
        title,
        completed: false,
        createdAt: serverTimestamp()
      });
      setActiveTab('tasks');
    }
    setAiPreview(null);
    setTranscript('');
  };

  const bg = isDark ? '#070707' : '#FAF7F0';
  const card = isDark ? '#14110A' : '#FFFFFF';
  const fg = isDark ? '#FFFFFF' : '#1A160E';

  if (!authReady) return <View style={[styles.center, { backgroundColor: '#070707' }]}><Text style={{ color: '#F5B82E', fontSize: 24, fontWeight: '900' }}>BrainBox</Text></View>;

  if (!user) {
    return (
      <SafeAreaView style={[styles.container, styles.center, { backgroundColor: bg, padding: 24 }]}>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
        <View style={[styles.card, { backgroundColor: card, width: '100%', padding: 24 }]}>
          <Text style={styles.logoTitle}>BrainBox Native</Text>
          <Text style={[styles.subText, { color: fg }]}>مساعدك الصوتي الذكي (Android & iOS)</Text>
          {authError ? <Text style={{ color: '#EF4444', fontSize: 12, marginBottom: 10 }}>{authError}</Text> : null}
          <TextInput value={email} onChangeText={setEmail} placeholder="Email" placeholderTextColor="#888" autoCapitalize="none" style={[styles.input, { color: fg }]} />
          <TextInput value={password} onChangeText={setPassword} placeholder="Password" placeholderTextColor="#888" secureTextEntry style={[styles.input, { color: fg }]} />
          <TouchableOpacity onPress={handleAuth} style={styles.goldBtn}>
            <Text style={styles.goldBtnText}>{isSignUp ? 'إنشاء حساب جديد' : 'تسجيل الدخول'}</Text>
          </TouchableOpacity>
          {!isSignUp && (
            <TouchableOpacity onPress={handleForgotPassword} style={{ marginTop: 12, alignItems: 'center' }}>
              <Text style={{ color: '#888', fontWeight: '700' }}>نسيت كلمة المرور؟</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={() => setIsSignUp(!isSignUp)} style={{ marginTop: 14, alignItems: 'center' }}>
            <Text style={{ color: '#D99B1E', fontWeight: '700' }}>{isSignUp ? 'لديك حساب؟ سجل دخول' : 'مستخدم جديد؟ أنشئ حساب'}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => setIsDark(!isDark)} style={styles.iconBtn}>
          <Ionicons name={isDark ? 'sunny' : 'moon'} size={22} color="#D99B1E" />
        </TouchableOpacity>
        <Text style={styles.logoHeader}>BrainBox</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {isAdmin && (
            <TouchableOpacity onPress={() => setShowAdminModal(true)} style={styles.adminBadge}>
              <Text style={{ color: '#000', fontWeight: '900', fontSize: 11 }}>👑 Admin ({allUsers.length})</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={() => signOut(auth)} style={styles.iconBtn}>
            <Ionicons name="log-out-outline" size={22} color="#EF4444" />
          </TouchableOpacity>
        </View>
      </View>

      {/* Gift Modal */}
      <Modal visible={giftAmount > 0} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.card, { backgroundColor: card, padding: 24, alignItems: 'center' }]}>
            <Text style={{ fontSize: 40, marginBottom: 8 }}>🎁</Text>
            <Text style={{ color: '#D99B1E', fontSize: 18, fontWeight: '900', textAlign: 'center', marginBottom: 16 }}>
              مبروك! جالك {giftAmount} فويس هدية إضافية من التطبيق 🎉
            </Text>
            <TouchableOpacity onPress={() => { setGiftAmount(0); setDoc(doc(db, 'users', user.uid), { pendingGift: 0 }, { merge: true }); }} style={[styles.goldBtn, { width: '100%' }]}>
              <Text style={styles.goldBtnText}>استلام الهدية ✨</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Body */}
      {activeTab === 'home' && (
        <View style={[styles.center, { flex: 1, paddingHorizontal: 20 }]}>
          <Text style={[styles.mainTitle, { color: fg }]}>تحدث الآن</Text>
          <Text style={[styles.subText, { color: fg }]}>اضغط على الميكروفون وقل مهمتك أو موعدك</Text>

          <TouchableOpacity onPress={toggleVoice} style={[styles.micCircle, isRecording && { transform: [{ scale: 1.08 }], borderColor: '#FFE066' }]}>
            <Ionicons name={isRecording ? 'stop' : 'mic'} size={64} color="#D99B1E" />
          </TouchableOpacity>

          <Text style={{ color: '#D99B1E', fontWeight: '800', marginTop: 14 }}>
            {isVip ? '👑 باقة مفتوحة ∞' : `${credits} فويس متبقي`}
          </Text>

          {transcript ? <Text style={{ color: '#D99B1E', marginTop: 10, fontWeight: '700' }}>"{transcript}"</Text> : null}
          {notice ? <Text style={{ color: '#EF4444', marginTop: 10, fontWeight: '800', textAlign: 'center' }}>{notice}</Text> : null}

          <View style={[styles.quickRow, { backgroundColor: card }]}>
            <TextInput value={manualText} onChangeText={setManualText} placeholder="اكتب فكرتك هنا..." placeholderTextColor="#888" style={{ flex: 1, color: fg, textAlign: 'right' }} />
            <TouchableOpacity onPress={() => { if (manualText.trim()) { analyzeCommand(manualText); setManualText(''); } }} style={styles.sendBtn}>
              <Ionicons name="send" size={18} color="#000" />
            </TouchableOpacity>
          </View>

          {aiPreview && (
            <View style={[styles.card, { backgroundColor: card, width: '100%', marginTop: 14, padding: 14 }]}>
              <Text style={{ color: '#D99B1E', fontWeight: '900', marginBottom: 6 }}>
                {aiPreview.kind === 'appointment' ? `📅 موعد ${aiPreview.dateLabel || ''}` : '✅ مهمة'}
              </Text>
              <TextInput value={aiPreview.title} onChangeText={(v) => setAiPreview({ ...aiPreview, title: v })} placeholder="العنوان" placeholderTextColor="#888" style={[styles.input, { color: fg, textAlign: 'right' }]} />
              {aiPreview.kind === 'appointment' && (
                <TextInput value={aiPreview.time24} onChangeText={(v) => setAiPreview({ ...aiPreview, time24: v })} placeholder="الوقت 17:30" placeholderTextColor="#888" keyboardType="numbers-and-punctuation" style={[styles.input, { color: fg, textAlign: 'center' }]} />
              )}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity onPress={() => { setAiPreview(null); setTranscript(''); }} style={[styles.goldBtn, { flex: 1, backgroundColor: '#EF444422' }]}>
                  <Text style={[styles.goldBtnText, { color: '#EF4444' }]}>إلغاء</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={savePreviewItem} style={[styles.goldBtn, { flex: 2 }]}>
                  <Text style={styles.goldBtnText}>تأكيد وحفظ</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      )}

      {activeTab === 'tasks' && (
        <ScrollView style={{ flex: 1, padding: 16 }}>
          <Text style={[styles.mainTitle, { color: fg, fontSize: 24, marginBottom: 12 }]}>مهامي ({tasks.length})</Text>
          {[...tasks].sort((a, b) => ((b.createdAt && b.createdAt.seconds) || 0) - ((a.createdAt && a.createdAt.seconds) || 0)).map(tk => (
            <View key={tk.id} style={[styles.card, { backgroundColor: card, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, padding: 14 }]}>
              <TouchableOpacity onPress={() => deleteDoc(doc(db, 'tasks', tk.id))}>
                <Ionicons name="trash-outline" size={20} color="#EF4444" />
              </TouchableOpacity>
              <Text style={{ color: fg, fontWeight: '700', flex: 1, textAlign: 'right', marginHorizontal: 10, textDecorationLine: tk.completed ? 'line-through' : 'none' }}>{tk.title}</Text>
              <TouchableOpacity onPress={() => updateDoc(doc(db, 'tasks', tk.id), { completed: !tk.completed })}>
                <Ionicons name={tk.completed ? 'checkbox' : 'square-outline'} size={24} color="#D99B1E" />
              </TouchableOpacity>
            </View>
          ))}
        </ScrollView>
      )}

      {activeTab === 'appointments' && (
        <ScrollView style={{ flex: 1, padding: 16 }}>
          <Text style={[styles.mainTitle, { color: fg, fontSize: 24, marginBottom: 12 }]}>مواعيدي ({appointments.length})</Text>
          {[...appointments].sort((a, b) => ((a.dayOffset || 0) - (b.dayOffset || 0)) || String(a.time24).localeCompare(String(b.time24))).map(ap => (
            <View key={ap.id} style={[styles.card, { backgroundColor: card, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, padding: 14 }]}>
              <TouchableOpacity onPress={() => deleteDoc(doc(db, 'appointments', ap.id))}>
                <Ionicons name="trash-outline" size={20} color="#EF4444" />
              </TouchableOpacity>
              <View style={{ flex: 1, alignItems: 'flex-end', marginHorizontal: 10 }}>
                <Text style={{ color: fg, fontWeight: '800' }}>{ap.title}</Text>
                <Text style={{ color: '#D99B1E', fontWeight: '900', marginTop: 4 }}>⏰ {ap.dayOffset === 1 ? 'بكرة' : ap.dayOffset === 2 ? 'بعد بكرة' : ap.dayOffset > 2 ? `بعد ${ap.dayOffset} أيام` : 'النهاردة'} {ap.time24} {ap.period || ''}</Text>
              </View>
            </View>
          ))}
        </ScrollView>
      )}

      {/* Admin Modal */}
      <Modal visible={showAdminModal} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={[styles.card, { backgroundColor: card, width: '100%', maxHeight: '85%', padding: 18 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 }}>
              <TouchableOpacity onPress={() => setShowAdminModal(false)}><Ionicons name="close" size={24} color={fg} /></TouchableOpacity>
              <Text style={{ color: '#D99B1E', fontWeight: '900', fontSize: 16 }}>👑 إدارة المستخدمين ({allUsers.length})</Text>
            </View>
            <ScrollView>
              {allUsers.map(u => {
                const c = Number(u.voiceCredits ?? 100);
                const nOn = u.notificationsEnabled !== false;
                return (
                  <View key={u.uid} style={[styles.card, { backgroundColor: bg, padding: 12, marginBottom: 10 }]}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { notificationsEnabled: !nOn }, { merge: true })} style={{ padding: 8, borderRadius: 10, backgroundColor: nOn ? '#10B98122' : '#EF444422' }}>
                        <Ionicons name={nOn ? 'notifications' : 'notifications-off'} size={20} color={nOn ? '#10B981' : '#EF4444'} />
                      </TouchableOpacity>
                      <Text style={{ color: fg, fontWeight: '800' }}>{u.email || u.uid}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { voiceCredits: Math.max(0, c - 1) }, { merge: true })} style={styles.stepBtn}><Text style={{ color: '#D99B1E', fontWeight: '900', fontSize: 18 }}>-</Text></TouchableOpacity>
                      <Text style={{ color: '#D99B1E', fontWeight: '900', fontSize: 18 }}>{c} فويس</Text>
                      <TouchableOpacity onPress={() => setDoc(doc(db, 'users', u.uid), { voiceCredits: c + 1 }, { merge: true })} style={[styles.stepBtn, { backgroundColor: '#F5B82E' }]}><Text style={{ color: '#000', fontWeight: '900', fontSize: 18 }}>+</Text></TouchableOpacity>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity onPress={() => { const amt = parseInt(giftInputs[u.uid] || '20', 10) || 20; setDoc(doc(db, 'users', u.uid), { voiceCredits: c + amt, pendingGift: amt }, { merge: true }); }} style={[styles.goldBtn, { flex: 1, paddingVertical: 8 }]}>
                        <Text style={styles.goldBtnText}>🎁 إرسال هدية</Text>
                      </TouchableOpacity>
                      <TextInput value={giftInputs[u.uid] || ''} onChangeText={v => setGiftInputs({ ...giftInputs, [u.uid]: v })} placeholder="20" placeholderTextColor="#888" keyboardType="numeric" style={[styles.input, { width: 65, marginBottom: 0, textAlign: 'center', color: fg }]} />
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Bottom Native Tab Bar */}
      <View style={[styles.tabBar, { backgroundColor: card }]}>
        {[
          { id: 'home', label: 'الرئيسية', icon: 'home' },
          { id: 'tasks', label: 'مهامي', icon: 'checkbox' },
          { id: 'appointments', label: 'مواعيدي', icon: 'calendar' }
        ].map(tab => (
          <TouchableOpacity key={tab.id} onPress={() => setActiveTab(tab.id)} style={styles.tabItem}>
            <Ionicons name={tab.icon} size={22} color={activeTab === tab.id ? '#D99B1E' : '#888'} />
            <Text style={{ color: activeTab === tab.id ? '#D99B1E' : '#888', fontSize: 11, fontWeight: '800', marginTop: 3 }}>{tab.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 18, paddingVertical: 12 },
  logoHeader: { fontSize: 20, fontWeight: '900', color: '#D99B1E' },
  logoTitle: { fontSize: 26, fontWeight: '900', color: '#D99B1E', textAlign: 'center', marginBottom: 6 },
  mainTitle: { fontSize: 32, fontWeight: '900', textAlign: 'center' },
  subText: { fontSize: 13, opacity: 0.75, textAlign: 'center', marginBottom: 18 },
  card: { borderRadius: 22, borderWidth: 1.5, borderColor: 'rgba(245,184,46,0.45)' },
  input: { borderWidth: 1, borderColor: 'rgba(245,184,46,0.45)', borderRadius: 14, padding: 12, marginBottom: 12 },
  goldBtn: { backgroundColor: '#F5B82E', borderRadius: 14, paddingVertical: 13, alignItems: 'center' },
  goldBtnText: { color: '#000', fontWeight: '900', fontSize: 14 },
  micCircle: { width: 145, height: 145, borderRadius: 75, borderWidth: 4, borderColor: '#F5B82E', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(245,184,46,0.08)' },
  quickRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 16, borderWidth: 1, borderColor: 'rgba(245,184,46,0.4)', paddingHorizontal: 12, paddingVertical: 6, marginTop: 18, width: '100%' },
  sendBtn: { backgroundColor: '#F5B82E', padding: 10, borderRadius: 12, marginLeft: 8 },
  tabBar: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 10, borderTopWidth: 1, borderColor: 'rgba(245,184,46,0.35)' },
  tabItem: { alignItems: 'center' },
  iconBtn: { padding: 8 },
  adminBadge: { backgroundColor: '#F5B82E', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.82)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  stepBtn: { width: 38, height: 38, borderRadius: 12, borderWidth: 1.5, borderColor: '#F5B82E', alignItems: 'center', justifyContent: 'center' }
});

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <SafeAreaView style={[styles.container, styles.center, { backgroundColor: '#070707', padding: 24 }]}>
          <Text style={{ color: '#F5B82E', fontSize: 22, fontWeight: '900', textAlign: 'center', marginBottom: 10 }}>BrainBox</Text>
          <Text style={{ color: '#FFFFFF', fontSize: 15, textAlign: 'center', lineHeight: 24 }}>
            حصلت مشكلة أثناء فتح التطبيق. اقفله وافتحه تاني، ولو استمرت ابعت صورة الشاشة دي للدعم.
          </Text>
          <Text style={{ color: '#888888', fontSize: 11, textAlign: 'center', marginTop: 14 }}>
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
