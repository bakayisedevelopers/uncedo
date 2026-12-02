import { deleteObject, getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { getFirebaseClients } from '../firebase/config';

export const PAYSTACK_DEMO_COLLECTION = 'platformMedia';
export const PAYSTACK_DEMO_DOC_ID = 'paystack_demo';

const DEFAULT_TITLE = 'End-to-end platform screen recording';
const DEFAULT_DESCRIPTION = 'Web catalog · WhatsApp booking · Paystack checkout & split payout';

function sanitizeFileName(fileName = '') {
  const base = String(fileName || 'uncedo-paystack-demo.mp4').trim();
  return base.replace(/[^a-zA-Z0-9._-]/g, '_') || 'uncedo-paystack-demo.mp4';
}

export function isSupportedDemoVideoFile(file) {
  if (!file) return false;
  const mime = String(file.type || '').toLowerCase();
  const name = String(file.name || '').toLowerCase();
  return (
    mime.startsWith('video/')
    || /\.(mp4|webm|mov|m4v)$/i.test(name)
  );
}

export function formatBytes(bytes = 0) {
  const value = Number(bytes || 0);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${value} B`;
  const kb = value / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function normalizeDemoRecord(snapshot) {
  if (!snapshot || !snapshot.exists()) {
    return null;
  }
  const data = snapshot.data() || {};
  return {
    id: snapshot.id,
    videoUrl: String(data.videoUrl || '').trim(),
    objectPath: String(data.objectPath || '').trim(),
    fileName: String(data.fileName || '').trim(),
    fileSizeBytes: Number(data.fileSizeBytes || 0),
    contentType: String(data.contentType || 'video/mp4').trim(),
    title: String(data.title || DEFAULT_TITLE).trim() || DEFAULT_TITLE,
    description: String(data.description || DEFAULT_DESCRIPTION).trim() || DEFAULT_DESCRIPTION,
    updatedAt: data.updatedAt || null,
    updatedByUid: String(data.updatedByUid || '').trim(),
    updatedByEmail: String(data.updatedByEmail || '').trim(),
  };
}

export async function getPaystackDemoRecord() {
  const clients = await getFirebaseClients();
  if (!clients) return null;

  const { db, firestoreModule } = clients;
  const { doc, getDoc } = firestoreModule;
  const snap = await getDoc(doc(db, PAYSTACK_DEMO_COLLECTION, PAYSTACK_DEMO_DOC_ID));
  return normalizeDemoRecord(snap);
}

export function subscribeToPaystackDemoRecord(onUpdate, onError) {
  let unsubscribe = () => {};
  let active = true;

  getFirebaseClients()
    .then((clients) => {
      if (!active || !clients) {
        onUpdate?.(null);
        return;
      }
      const { db, firestoreModule } = clients;
      const { doc, onSnapshot } = firestoreModule;
      unsubscribe = onSnapshot(
        doc(db, PAYSTACK_DEMO_COLLECTION, PAYSTACK_DEMO_DOC_ID),
        (snap) => {
          onUpdate?.(normalizeDemoRecord(snap));
        },
        (error) => {
          onError?.(error);
        },
      );
    })
    .catch((error) => {
      if (active) onError?.(error);
    });

  return () => {
    active = false;
    unsubscribe?.();
  };
}

async function safeDeleteStorageObject(storage, objectPath) {
  const normalizedPath = String(objectPath || '').trim();
  if (!storage || !normalizedPath) return;
  try {
    await deleteObject(ref(storage, normalizedPath));
  } catch (error) {
    const code = String(error?.code || '').toLowerCase();
    if (code === 'storage/object-not-found') return;
    console.warn('Unable to delete previous demo video from storage.', error);
  }
}

export async function uploadPaystackDemoVideo({
  file,
  title = DEFAULT_TITLE,
  description = DEFAULT_DESCRIPTION,
  previousObjectPath = '',
  onProgress,
  onTaskCreated,
}) {
  if (!file) {
    throw new Error('Please choose a video file to upload.');
  }
  if (!isSupportedDemoVideoFile(file)) {
    throw new Error('Unsupported file format. Please upload an MP4, WebM, or MOV video.');
  }

  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { auth, db, storage, firestoreModule } = clients;
  const { doc, serverTimestamp, setDoc } = firestoreModule;
  const currentUser = auth?.currentUser || null;
  const safeName = sanitizeFileName(file.name);
  const objectPath = `platform-media/paystack-demo/${Date.now()}-${safeName}`;
  const storageRef = ref(storage, objectPath);
  const contentType = String(file.type || '').trim() || 'video/mp4';

  const uploadTask = uploadBytesResumable(storageRef, file, {
    contentType,
    cacheControl: 'public,max-age=3600',
  });
  onTaskCreated?.(uploadTask);

  await new Promise((resolve, reject) => {
    uploadTask.on(
      'state_changed',
      (snapshot) => {
        const totalBytes = Number(snapshot.totalBytes || file.size || 0);
        const bytesTransferred = Number(snapshot.bytesTransferred || 0);
        const percent = totalBytes > 0 ? Math.min(100, Math.round((bytesTransferred / totalBytes) * 100)) : 0;
        onProgress?.({
          percent,
          bytesTransferred,
          totalBytes,
          state: snapshot.state,
        });
      },
      (error) => {
        reject(error);
      },
      () => {
        resolve();
      },
    );
  });

  const videoUrl = await getDownloadURL(uploadTask.snapshot.ref);
  const payload = {
    videoUrl,
    objectPath,
    fileName: String(file.name || safeName).trim(),
    fileSizeBytes: Number(file.size || 0),
    contentType,
    title: String(title || DEFAULT_TITLE).trim() || DEFAULT_TITLE,
    description: String(description || DEFAULT_DESCRIPTION).trim() || DEFAULT_DESCRIPTION,
    updatedAt: serverTimestamp(),
    updatedByUid: String(currentUser?.uid || '').trim(),
    updatedByEmail: String(currentUser?.email || '').trim(),
  };

  await setDoc(doc(db, PAYSTACK_DEMO_COLLECTION, PAYSTACK_DEMO_DOC_ID), payload, { merge: true });

  if (previousObjectPath && previousObjectPath !== objectPath) {
    await safeDeleteStorageObject(storage, previousObjectPath);
  }

  return payload;
}

export async function updatePaystackDemoMetadata({ title, description }) {
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { auth, db, firestoreModule } = clients;
  const { doc, serverTimestamp, setDoc } = firestoreModule;
  const currentUser = auth?.currentUser || null;

  await setDoc(
    doc(db, PAYSTACK_DEMO_COLLECTION, PAYSTACK_DEMO_DOC_ID),
    {
      title: String(title || DEFAULT_TITLE).trim() || DEFAULT_TITLE,
      description: String(description || DEFAULT_DESCRIPTION).trim() || DEFAULT_DESCRIPTION,
      updatedAt: serverTimestamp(),
      updatedByUid: String(currentUser?.uid || '').trim(),
      updatedByEmail: String(currentUser?.email || '').trim(),
    },
    { merge: true },
  );
}

export async function removePaystackDemoVideo({ objectPath = '' } = {}) {
  const clients = await getFirebaseClients();
  if (!clients) {
    throw new Error('Firebase is not configured for the admin app.');
  }

  const { auth, db, storage, firestoreModule } = clients;
  const { doc, serverTimestamp, setDoc } = firestoreModule;
  const currentUser = auth?.currentUser || null;

  await safeDeleteStorageObject(storage, objectPath);
  await setDoc(
    doc(db, PAYSTACK_DEMO_COLLECTION, PAYSTACK_DEMO_DOC_ID),
    {
      videoUrl: '',
      objectPath: '',
      fileName: '',
      fileSizeBytes: 0,
      contentType: '',
      updatedAt: serverTimestamp(),
      updatedByUid: String(currentUser?.uid || '').trim(),
      updatedByEmail: String(currentUser?.email || '').trim(),
    },
    { merge: true },
  );
}
