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
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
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

export default function App() {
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

  const handleAuth = async () => {
    setAuthError('');
    try {
      if (isSignUp) {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (e) {
      setAuthError(e.message);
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
    const now = new Date();
    const isRel = /(كمان|بعد|خلال)/i.test(text);
    const isAppt = isRel || /(فكرني|ذكرني|اجتماع|موعد|معاد|ميعاد|زيارة|الساعة)/i.test(text);
    let target = new Date(now.getTime() + 60 * 60 * 1000);

    if (/(نص\s*ساعة)/i.test(text)) target = new Date(now.getTime() + 30 * 60 * 1000);
    else if (/(ربع\s*ساعة)/i.test(text)) target = new Date(now.getTime() + 15 * 60 * 1000);
    else if (/(ساعتين)/i.test(text)) target = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    else {
      const m = text.match(/(\d{1,2})(?::(\d{2}))?/);
      if (m && !isRel) {
        let h = parseInt(m[1], 10);
        const min = parseInt(m[2] || '0', 10);
        if (/(مساء|عصر|ظهر)/i.test(text) && h < 12) h += 12;
        target.setHours(h, min, 0, 0);
      }
    }

    const time24 = `${String(target.getHours()).padStart(2, '0')}:${String(target.getMinutes()).padStart(2, '0')}`;
    setAiPreview({ kind: isAppt ? 'appointment' : 'task', title: text, time24, triggerDate: target });
  };

  const savePreviewItem = async () => {
    if (!aiPreview || !user) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!isVip) {
      setDoc(doc(db, 'users', user.uid), { voiceCredits: Math.max(0, credits - 1) }, { merge: true });
    }
    if (aiPreview.kind === 'appointment') {
      await addDoc(collection(db, 'appointments'), {
        uid: user.uid,
        title: aiPreview.title,
        time24: aiPreview.time24,
        time: aiPreview.time24,
        period: '',
        location: 'مقر العمل',
        dayOffset: 0,
        createdAt: serverTimestamp()
      });
      if (notifsEnabled && aiPreview.triggerDate.getTime() > Date.now()) {
        await Notifications.scheduleNotificationAsync({
          content: { title: `⏰ ${aiPreview.title}`, body: `موعدك الآن (${aiPreview.time24})`, sound: true },
          trigger: aiPreview.triggerDate,
        });
      }
      setActiveTab('appointments');
    } else {
      await addDoc(collection(db, 'tasks'), {
        uid: user.uid,
        title: aiPreview.title,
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
        {isAdmin ? (
          <TouchableOpacity onPress={() => setShowAdminModal(true)} style={styles.adminBadge}>
            <Text style={{ color: '#000', fontWeight: '900', fontSize: 11 }}>👑 Admin ({allUsers.length})</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity onPress={() => signOut(auth)} style={styles.iconBtn}>
            <Ionicons name="log-out-outline" size={22} color="#EF4444" />
          </TouchableOpacity>
        )}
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

          <View style={[styles.quickRow, { backgroundColor: card }]}>
            <TextInput value={manualText} onChangeText={setManualText} placeholder="اكتب فكرتك هنا..." placeholderTextColor="#888" style={{ flex: 1, color: fg, textAlign: 'right' }} />
            <TouchableOpacity onPress={() => { if (manualText.trim()) { analyzeCommand(manualText); setManualText(''); } }} style={styles.sendBtn}>
              <Ionicons name="send" size={18} color="#000" />
            </TouchableOpacity>
          </View>

          {aiPreview && (
            <View style={[styles.card, { backgroundColor: card, width: '100%', marginTop: 14, padding: 14 }]}>
              <Text style={{ color: '#D99B1E', fontWeight: '900', marginBottom: 6 }}>
                {aiPreview.kind === 'appointment' ? `📅 موعد (${aiPreview.time24})` : '✅ مهمة'}
              </Text>
              <Text style={{ color: fg, fontWeight: '700', marginBottom: 10 }}>{aiPreview.title}</Text>
              <TouchableOpacity onPress={savePreviewItem} style={styles.goldBtn}>
                <Text style={styles.goldBtnText}>تأكيد وحفظ</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}

      {activeTab === 'tasks' && (
        <ScrollView style={{ flex: 1, padding: 16 }}>
          <Text style={[styles.mainTitle, { color: fg, fontSize: 24, marginBottom: 12 }]}>مهامي ({tasks.length})</Text>
          {tasks.map(tk => (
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
          {appointments.map(ap => (
            <View key={ap.id} style={[styles.card, { backgroundColor: card, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, padding: 14 }]}>
              <TouchableOpacity onPress={() => deleteDoc(doc(db, 'appointments', ap.id))}>
                <Ionicons name="trash-outline" size={20} color="#EF4444" />
              </TouchableOpacity>
              <View style={{ flex: 1, alignItems: 'flex-end', marginHorizontal: 10 }}>
                <Text style={{ color: fg, fontWeight: '800' }}>{ap.title}</Text>
                <Text style={{ color: '#D99B1E', fontWeight: '900', marginTop: 4 }}>⏰ {ap.time24}</Text>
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