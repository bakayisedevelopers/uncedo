import { collection, doc, getDocs, onSnapshot, query, serverTimestamp, updateDoc, where, writeBatch } from 'firebase/firestore';
import { getFirebaseClients } from '../firebase/config';

function getNotificationTimeMs(item = {}) {
  const numericMs = Number(item?.createdAtMs || 0);
  if (Number.isFinite(numericMs) && numericMs > 0) return numericMs;
  if (typeof item?.createdAt?.toMillis === 'function') return item.createdAt.toMillis();
  if (typeof item?.createdAt?.seconds === 'number') return item.createdAt.seconds * 1000;
  const parsed = Date.parse(item?.createdAt || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

export function subscribeToNotifications(userId, onData, onError) {
  if (!userId) {
    onData?.([]);
    return () => {};
  }
  const { db } = getFirebaseClients();
  return onSnapshot(
    query(collection(db, 'notifications'), where('userId', '==', userId)),
    (snapshot) => {
      const items = snapshot.docs
        .map((item) => ({ id: item.id, ...item.data() }))
        .sort((left, right) => getNotificationTimeMs(right) - getNotificationTimeMs(left));
      onData?.(items);
    },
    (error) => onError?.(error),
  );
}

export async function markNotificationRead(notificationId) {
  if (!notificationId) return;
  const { db } = getFirebaseClients();
  await updateDoc(doc(db, 'notifications', notificationId), {
    read: true,
    readAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

export async function markAllNotificationsRead(userId) {
  if (!userId) return;
  const { db } = getFirebaseClients();
  const snapshot = await getDocs(query(collection(db, 'notifications'), where('userId', '==', userId), where('read', '==', false)));
  if (snapshot.empty) return;
  const batch = writeBatch(db);
  snapshot.docs.forEach((item) => batch.update(item.ref, { read: true, readAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  await batch.commit();
}
