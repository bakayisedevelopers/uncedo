import { doc, onSnapshot } from 'firebase/firestore';
import { db, firebaseConfigured } from '../firebase/config';

export const PAYSTACK_DEMO_COLLECTION = 'platformMedia';
export const PAYSTACK_DEMO_DOC_ID = 'paystack_demo';

const DEFAULT_TITLE = 'End-to-end platform screen recording';
const DEFAULT_DESCRIPTION = 'Web catalog · WhatsApp booking · Paystack checkout & split payout';

function normalizePaystackDemoDoc(snapshot) {
  if (!snapshot || !snapshot.exists()) {
    return {
      videoUrl: '',
      fileName: '',
      fileSizeBytes: 0,
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      updatedAt: null,
    };
  }
  const data = snapshot.data() || {};
  return {
    videoUrl: String(data.videoUrl || '').trim(),
    fileName: String(data.fileName || '').trim(),
    fileSizeBytes: Number(data.fileSizeBytes || 0),
    title: String(data.title || DEFAULT_TITLE).trim() || DEFAULT_TITLE,
    description: String(data.description || DEFAULT_DESCRIPTION).trim() || DEFAULT_DESCRIPTION,
    updatedAt: data.updatedAt || null,
  };
}

export function subscribeToPaystackDemoVideo(onUpdate, onError) {
  if (!firebaseConfigured || !db) {
    onUpdate?.({
      videoUrl: '',
      fileName: '',
      fileSizeBytes: 0,
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      updatedAt: null,
    });
    return () => {};
  }

  return onSnapshot(
    doc(db, PAYSTACK_DEMO_COLLECTION, PAYSTACK_DEMO_DOC_ID),
    (snapshot) => {
      onUpdate?.(normalizePaystackDemoDoc(snapshot));
    },
    (error) => {
      onError?.(error);
    },
  );
}
