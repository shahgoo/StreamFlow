import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.streamflow.tv',
  appName: 'StreamFlow',
  webDir: 'dist',
  server: { androidScheme: 'https' },
  android: { backgroundColor: '#06080F' },
  plugins: {
    CapacitorHttp: { enabled: false }, // web already calls APIs directly; global patch breaks Firestore
  },
};

export default config;
