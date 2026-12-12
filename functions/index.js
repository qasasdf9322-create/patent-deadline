// Cloud Functions entry: the MCP server for the patent deadline app.
// Served through Firebase Hosting (firebase.json rewrites every path here),
// so the connector URL is https://<project>.web.app/mcp.
import {onRequest} from 'firebase-functions/v2/https';
import {defineString} from 'firebase-functions/params';
import {initializeApp} from 'firebase-admin/app';
import {getFirestore} from 'firebase-admin/firestore';
import {getAuth} from 'firebase-admin/auth';
import {buildApp} from './src/app.js';

// Asked once by `firebase deploy` and saved to functions/.env.<project> (kept out of git).
const ALLOWED_EMAIL = defineString('ALLOWED_EMAIL', {
  description: '커넥터를 연결할 수 있는 유일한 Google 계정 이메일 (특허기한 앱에 로그인하는 본인 계정)',
});
const PUBLIC_URL = defineString('PUBLIC_URL', {
  description: '서버 공개 주소 (Firebase Hosting 주소)',
  default: 'https://patent-deadline.web.app',
});
const EXTRA_REDIRECT_URIS = defineString('EXTRA_REDIRECT_URIS', {
  description: 'Claude 외에 허용할 OAuth redirect URI (쉼표로 구분, 보통 비워 둠)',
  default: '',
});

// Same web config as index.html (a public project identifier, not a secret).
const FIREBASE_WEB = {
  apiKey: 'AIzaSyC6S2inaa9Zipf-ncTH1LC83ctQSGBNnaU',
  authDomain: 'patent-deadline.firebaseapp.com',
  projectId: 'patent-deadline',
  appId: '1:109759757923:web:cfdf694401845ad954c256',
};

initializeApp();
let app;
function getApp() {
  if (!app) {
    const emu = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    app = buildApp({
      db: getFirestore(),
      auth: getAuth(),
      baseUrl: PUBLIC_URL.value(),
      allowedEmail: () => ALLOWED_EMAIL.value(),
      extraRedirects: EXTRA_REDIRECT_URIS.value().split(',').map(s => s.trim()).filter(Boolean),
      webConfig: {firebase: FIREBASE_WEB, authEmulator: emu ? 'http://' + emu : null},
    });
  }
  return app;
}

export const mcp = onRequest({
  region: 'asia-northeast3',
  invoker: 'public',      // Claude must reach it; access is controlled by the OAuth token.
  memory: '256MiB',
  timeoutSeconds: 60,
  maxInstances: 3,
  concurrency: 40,
}, (req, res) => getApp()(req, res));
