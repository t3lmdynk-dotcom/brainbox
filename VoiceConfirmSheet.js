// Voice/text confirmation as a bottom sheet over the whole screen.
import React from 'react';
import { Modal, View, ScrollView, KeyboardAvoidingView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function VoiceConfirmSheet({ visible, onCancel, color, children }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent
      navigationBarTranslucent onRequestClose={onCancel}>
      {/* No tap-outside dismiss, so a recording is not lost by accident. */}
      <KeyboardAvoidingView behavior="padding" style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: color, marginTop: insets.top + 12 }]}>
          <ScrollView keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: 18, paddingBottom: 18 + insets.bottom }}>
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.85)' },
  sheet: {
    flexShrink: 1, borderTopLeftRadius: 28, borderTopRightRadius: 28,
    borderWidth: 1, borderColor: 'rgba(245,184,46,0.6)',
  },
});
