import dotenv from 'dotenv';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const localOrigins = [
  'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3000', 'http://localhost:5001',
  'http://localhost:5175', 'http://localhost:4173', 'https://karmic-canteen-web.vercel.app', 'https://elliptic-stunned-nutmeg.ngrok-free.dev'
];

export function parseConfig(env: NodeJS.ProcessEnv) {
  const mode = env.NODE_ENV || 'development';
  if (!['development', 'test', 'production'].includes(mode)) throw new Error('Invalid NODE_ENV');
  const port = Number(env.PORT ?? 5001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const origins = env.CORS_ORIGINS
    ? env.CORS_ORIGINS.split(',').map(value => value.trim())
    : mode === 'production' ? [] : localOrigins;
  for (const origin of origins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin || !/^https?:\/\//.test(origin)) {
      throw new Error('CORS_ORIGINS must contain only HTTP(S) origins without paths');
    }
  }
  if (mode === 'production') {
    if (!env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim() && !env.FIREBASE_PROJECT_ID?.trim() && !env.GCLOUD_PROJECT?.trim()) {
      throw new Error('Configure Firebase service credentials or a project ID with application default credentials');
    }
    if (!env.FIREBASE_WEB_API_KEY?.trim() && !env.VITE_FIREBASE_API_KEY?.trim()) {
      throw new Error('Missing FIREBASE_WEB_API_KEY');
    }
  }
  return { port, host: env.HOST || '127.0.0.1', origins };
}

export function loadConfig() {
  const root = resolve(__dirname, '../..');
  dotenv.config({ path: resolve(root, '.env') });
  // Existing local installs keep the public web API key in the frontend.
  const webEnv = resolve(root, '../frontend/.env');
  if ((!process.env.NODE_ENV || process.env.NODE_ENV === 'development') &&
      !process.env.FIREBASE_WEB_API_KEY && !process.env.VITE_FIREBASE_API_KEY && existsSync(webEnv)) {
    const key = dotenv.parse(readFileSync(webEnv)).VITE_FIREBASE_API_KEY;
    if (key) process.env.FIREBASE_WEB_API_KEY = key;
  }
  return parseConfig(process.env);
}

export type Config = ReturnType<typeof parseConfig>;
