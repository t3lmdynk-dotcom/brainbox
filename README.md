# BrainBox

BrainBox is an Arabic (Egyptian dialect) voice assistant for personal tasks and appointments, built with Expo and React Native.

## Features

- Voice commands in Egyptian Arabic (ar-EG)
- Automatic classification of tasks and appointments
- Local notifications for appointments
- Email/password accounts with Firebase Authentication
- Per-user tasks and appointments in Cloud Firestore
- Voice credits, VIP status, and an owner admin panel

## Tech stack

- Expo / React Native
- Firebase Authentication
- Cloud Firestore
- expo-speech-recognition
- expo-notifications

## Security

Firestore access is governed by `firestore.rules`: signed-in users can only access their own tasks and appointments, and credit/VIP/admin fields cannot be self-assigned by clients.

## Status

Native Android/iOS app in development. There is currently no public web version.
