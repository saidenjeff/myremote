import { initializeApp, type FirebaseOptions } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import appletConfig from '../../firebase-applet-config.json';
import type { SignalingTransport } from './types';

interface AppletFirebaseConfig {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  databaseURL?: string;
  firestoreDatabaseId?: string;
  measurementId?: string;
}

const rawAppletConfig = appletConfig as AppletFirebaseConfig;

// Supports Netlify environment variables first, falling back to provisioned firebase-applet-config.json
const envApiKey = import.meta.env.VITE_FIREBASE_API_KEY?.trim();
const envAuthDomain = import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim();
const envProjectId = import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim();
const envStorageBucket = import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim();
const envMessagingSenderId = import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim();
const envAppId = import.meta.env.VITE_FIREBASE_APP_ID?.trim();
const envDatabaseUrl = import.meta.env.VITE_FIREBASE_DATABASE_URL?.trim();
const envFirestoreDatabaseId = import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID?.trim();

const resolvedDatabaseUrl = envDatabaseUrl || rawAppletConfig.databaseURL || '';
const resolvedFirestoreDatabaseId = envFirestoreDatabaseId || rawAppletConfig.firestoreDatabaseId || '(default)';

const firebaseConfig: FirebaseOptions = {
  apiKey: envApiKey || rawAppletConfig.apiKey,
  authDomain: envAuthDomain || rawAppletConfig.authDomain,
  projectId: envProjectId || rawAppletConfig.projectId,
  storageBucket: envStorageBucket || rawAppletConfig.storageBucket,
  messagingSenderId: envMessagingSenderId || rawAppletConfig.messagingSenderId,
  appId: envAppId || rawAppletConfig.appId,
  ...(resolvedDatabaseUrl ? { databaseURL: resolvedDatabaseUrl } : {}),
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db =
  resolvedFirestoreDatabaseId && resolvedFirestoreDatabaseId !== '(default)'
    ? getFirestore(app, resolvedFirestoreDatabaseId)
    : getFirestore(app);

let realtimeDb: Database | null = null;
if (resolvedDatabaseUrl) {
  try {
    realtimeDb = getDatabase(app, resolvedDatabaseUrl);
  } catch (err) {
    console.warn('Realtime Database initialization skipped; using Firestore signaling transport.', err);
    realtimeDb = null;
  }
}

export const rtdb: Database | null = realtimeDb;
export const hasRealtimeDb = realtimeDb !== null;
export const defaultSignalingTransport: SignalingTransport = hasRealtimeDb ? 'rtdb' : 'firestore';
export const firebaseProjectId = firebaseConfig.projectId ?? '';
export const firestoreDatabaseId = resolvedFirestoreDatabaseId;
export const BOOTSTRAPPED_ADMIN_EMAIL = 'saidenjeff@gmail.com';

// Mandatory startup connectivity check
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration: the Firestore client is offline.');
    }
  }
}
void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export const FIRESTORE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId || 'gen-lang-client-0160626284'}/firestore/databases/${resolvedFirestoreDatabaseId}/data?openUpgradeDialog=true`;

export function isQuotaExceededError(error: unknown): boolean {
  if (!error) return false;
  const code = (error as { code?: string })?.code ?? '';
  const msg = error instanceof Error ? error.message : String(error);
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.toLowerCase().includes('quota')
  );
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  if (isQuotaExceededError(error)) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('myremote:firestore-quota-exceeded'));
    }
    throw new Error(
      'Daily Firestore free-tier quota exceeded. Quota resets at midnight Pacific Time, or you can upgrade your database in Firebase Console.',
    );
  }
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
