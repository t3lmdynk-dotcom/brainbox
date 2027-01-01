// BrainBox full-screen reminder support (Android):
// - Declares USE_FULL_SCREEN_INTENT + RECEIVE_BOOT_COMPLETED so scheduled
//   reminders can launch a full-screen alarm UI and survive a reboot.
// - Marks MainActivity showWhenLocked/turnScreenOn so the alarm screen can
//   appear over the lock screen.
// - Copies assets/alarm.wav (appointment bell) and assets/adhan.mp3
//   (prayer adhan recording) into res/raw so their notification channels
//   can use them as sounds even when the app process is not running.
const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const PERMISSIONS = [
  'android.permission.USE_FULL_SCREEN_INTENT',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  // Background operation is a basic requirement: lets the first-run setup
  // ask Android to exempt BrainBox from battery optimization so reminders
  // fire on time, full-screen, even when the app is closed.
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.FOREGROUND_SERVICE',
];

function withAlarmManifest(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest['uses-permission'] = manifest['uses-permission'] || [];
    for (const name of PERMISSIONS) {
      const exists = manifest['uses-permission'].some(
        (p) => p.$ && p.$['android:name'] === name
      );
      if (!exists) manifest['uses-permission'].push({ $: { 'android:name': name } });
    }
    const application = manifest.application && manifest.application[0];
    const activities = (application && application.activity) || [];
    const main = activities.find(
      (a) => a.$ && (a.$['android:name'] === '.MainActivity' || a.$['android:name'].endsWith('.MainActivity'))
    );
    if (main) {
      main.$['android:showWhenLocked'] = 'true';
      main.$['android:turnScreenOn'] = 'true';
    }
    return cfg;
  });
}

function withAlarmSound(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const src = path.join(cfg.modRequest.projectRoot, 'assets', 'alarm.wav');
      const destDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app', 'src', 'main', 'res', 'raw'
      );
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(src, path.join(destDir, 'alarm.wav'));
      const adhanSrc = path.join(cfg.modRequest.projectRoot, 'assets', 'adhan.mp3');
      if (fs.existsSync(adhanSrc)) {
        fs.copyFileSync(adhanSrc, path.join(destDir, 'adhan.mp3'));
      }
      return cfg;
    },
  ]);
}

module.exports = (config) => withAlarmSound(withAlarmManifest(config));
