const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// Firebase 10 registers Auth twice under package exports (SDK 53+).
config.resolver.unstable_enablePackageExports = false;

module.exports = config;
