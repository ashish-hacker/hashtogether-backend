import { applicationDefault, cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

export function createFirebase(config) {
  let credential;
  if (config.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    let serviceAccount;
    try {
      serviceAccount = JSON.parse(Buffer.from(config.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'));
      credential = cert(serviceAccount);
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_BASE64 must encode a valid Firebase service-account JSON.');
    }
    if (serviceAccount.project_id !== config.FIREBASE_PROJECT_ID) {
      throw new Error('Firebase service account and FIREBASE_PROJECT_ID must refer to the same project.');
    }
  } else {
    credential = applicationDefault();
  }
  const app = initializeApp({ credential, projectId: config.FIREBASE_PROJECT_ID });
  const db = getFirestore(app);
  return {
    verifyToken: (token) => getAuth(app).verifyIdToken(token, true),
    store: {
      async create(attempt) {
        const ref = db.collection('attempts').doc();
        await ref.set(attempt);
        return ref.id;
      },
      async get(id) {
        const doc = await db.collection('attempts').doc(id).get();
        return doc.exists ? doc.data() : null;
      },
      async update(id, changes) {
        await db.collection('attempts').doc(id).update(changes);
      },
    },
  };
}
