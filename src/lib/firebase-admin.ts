import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

function isValidPemPrivateKey(key: string): boolean {
  return key.includes('-----BEGIN') && key.includes('PRIVATE KEY-----');
}

function loadOptionalServiceAccount(): ServiceAccount | null {
  const rawJson = process.env['FIREBASE_SERVICE_ACCOUNT_JSON']?.trim();
  if (rawJson) {
    try {
      const decoded = rawJson.startsWith('{')
        ? rawJson
        : Buffer.from(rawJson, 'base64').toString('utf8');
      const parsed = JSON.parse(decoded) as Record<string, unknown>;
      const projectId = String(parsed['projectId'] ?? parsed['project_id'] ?? '').trim();
      const clientEmail = String(parsed['clientEmail'] ?? parsed['client_email'] ?? '').trim();
      const privateKey = String(parsed['privateKey'] ?? parsed['private_key'] ?? '')
        .replace(/\\n/g, '\n')
        .trim();

      if (projectId && clientEmail && isValidPemPrivateKey(privateKey)) {
        return { projectId, clientEmail, privateKey };
      }
      console.warn(
        'FIREBASE_SERVICE_ACCOUNT_JSON is incomplete or missing a valid private key; privileged Admin SDK features remain disabled.',
      );
    } catch (err) {
      console.warn(
        'FIREBASE_SERVICE_ACCOUNT_JSON could not be parsed; privileged Admin SDK features remain disabled.',
        err instanceof Error ? err.message : err,
      );
    }
  }

  const clientEmail = process.env['FIREBASE_CLIENT_EMAIL']?.trim();
  const privateKeyRaw = process.env['FIREBASE_PRIVATE_KEY']?.trim();
  const projectId =
    process.env['FIREBASE_PROJECT_ID']?.trim() || firebaseConfig.projectId;

  if (clientEmail && privateKeyRaw && projectId) {
    const normalizedKey = privateKeyRaw.replace(/\\n/g, '\n');
    if (isValidPemPrivateKey(normalizedKey)) {
      return {
        projectId,
        clientEmail,
        privateKey: normalizedKey,
      };
    }
    console.warn(
      'FIREBASE_PRIVATE_KEY is not a valid PEM private key; privileged Admin SDK features remain disabled.',
    );
  }

  return null;
}

const resolvedProjectId =
  process.env['FIREBASE_PROJECT_ID']?.trim() || firebaseConfig.projectId;

let privilegedConfigured = false;

function initAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }

  const serviceAccount = loadOptionalServiceAccount();
  if (serviceAccount) {
    try {
      const app = initializeApp({
        credential: cert(serviceAccount),
        projectId: resolvedProjectId,
      });
      privilegedConfigured = true;
      return app;
    } catch (err) {
      console.warn(
        'Failed to initialize Firebase Admin service account credential; falling back to keyless ID token verification.',
        err instanceof Error ? err.message : err,
      );
    }
  }

  // Keyless initialization supports full RS256 cryptographic ID token verification
  // against Google's public x509 signing certificates without requiring a private key.
  return initializeApp({
    projectId: resolvedProjectId,
  });
}

const adminApp = initAdminApp();

export const adminAuth = getAuth(adminApp);
export const firebaseProjectId = resolvedProjectId;

export function isFirebaseAdminPrivilegedConfigured(): boolean {
  return privilegedConfigured;
}

export function getFirebaseAdminPrivilegedDisabledMessage(): string {
  return 'This Firebase Admin feature requires FIREBASE_PRIVATE_KEY and FIREBASE_CLIENT_EMAIL (or FIREBASE_SERVICE_ACCOUNT_JSON) to be configured.';
}
