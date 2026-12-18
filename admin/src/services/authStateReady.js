export async function waitForAuthReady(auth, subscribe) {
  if (!auth) throw new Error('Product sign-in is not available in this environment.');
  if (typeof auth.authStateReady === 'function') {
    await auth.authStateReady();
    return auth.currentUser || null;
  }
  if (typeof subscribe !== 'function') {
    throw new Error('Product sign-in could not be restored in this environment.');
  }
  return new Promise((resolve, reject) => {
    let unsubscribe = null;
    let unsubscribeRequested = false;
    const cleanup = () => {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      } else {
        unsubscribeRequested = true;
      }
    };
    const finish = (callback, value) => {
      cleanup();
      callback(value);
    };
    unsubscribe = subscribe(
      auth,
      (user) => finish(resolve, user || null),
      (error) => finish(reject, error),
    );
    if (unsubscribeRequested && unsubscribe) unsubscribe();
  });
}
