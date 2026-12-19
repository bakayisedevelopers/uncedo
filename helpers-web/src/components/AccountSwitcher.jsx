import { useEffect, useState } from 'react';
import { ChevronDown, Loader2, UserRound } from 'lucide-react';
import { startBakayiseBrokerSignIn } from '../services/bakayiseBrokerService';
import { getFirebaseClients } from '../firebase/config';

export default function AccountSwitcher({ user, returnTo = '/', productHref = '' }) {
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [centralProfile, setCentralProfile] = useState(null);
  useEffect(() => {
    let active = true;
    if (!user) return () => { active = false; };
    const productUser = getFirebaseClients().auth.currentUser;
    if (!productUser) return () => { active = false; };
    void productUser.getIdTokenResult().then(({ claims = {} }) => {
      if (active && claims.bakayiseUid) setCentralProfile({
        productUid: productUser.uid,
        displayName: String(claims.bakayiseDisplayName || ''),
        email: String(claims.bakayiseEmail || ''),
        photoURL: String(claims.bakayisePhotoURL || ''),
      });
    }).catch(() => {});
    return () => { active = false; };
  }, [user?.uid]);
  if (!user) return null;
  const linkedProfile = centralProfile?.productUid === user.uid ? centralProfile : null;
  const name = linkedProfile?.displayName || user.displayName || user.email || 'Bakayise account';
  const switchAccount = () => {
    setStarting(true);
    setError('');
    try { startBakayiseBrokerSignIn({ action: 'signin', returnTo, switchAccount: true }); }
    catch (reason) { setStarting(false); setError(reason?.message || 'Could not open the Bakayise account chooser.'); }
  };
  return <div className="relative">
    <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label="Open account menu" className="inline-flex h-10 items-center gap-2 rounded-full border border-border bg-surface p-1 pr-2 shadow-sm hover:border-tealbrand-500">
      <span className="grid h-8 w-8 place-items-center overflow-hidden rounded-full bg-tealbrand-50 text-sm font-bold text-tealbrand-800">{linkedProfile?.photoURL || user.photoURL ? <img src={linkedProfile?.photoURL || user.photoURL} alt="" className="h-full w-full object-cover" /> : (name[0]?.toUpperCase() || <UserRound className="h-4 w-4" />)}</span><span className="hidden max-w-28 truncate text-xs font-semibold text-ink-900 sm:block">{name.split(/\s+/)[0]}</span><ChevronDown className="h-3.5 w-3.5 text-ink-500" />
    </button>
    {open ? <div className="absolute right-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-surface p-3 text-ink-900 shadow-xl">
      <div className="border-b border-border px-2 pb-3"><p className="truncate text-sm font-semibold">{name}</p><p className="truncate text-xs text-ink-500">{linkedProfile?.email || user.email || ''}</p><p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-tealbrand-700">Bakayise account · Uncedo Helpers</p></div>
      <button type="button" onClick={switchAccount} disabled={starting} className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-tealbrand-700 px-3 py-2.5 text-xs font-bold text-white hover:bg-tealbrand-800 disabled:opacity-70">{starting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Switch account</button>
      {error ? <p role="alert" className="mt-2 text-xs leading-5 text-red-700">{error}</p> : null}
      {productHref ? <a href={productHref} className="mt-1 block rounded-xl px-3 py-2 text-center text-xs font-semibold text-ink-600 hover:bg-canvas">Helper profile</a> : null}
      <a href="https://bakayise.com/account" target="_blank" rel="noreferrer" className="mt-2 block rounded-xl px-3 py-2 text-center text-xs font-semibold text-ink-600 hover:bg-canvas">Manage Bakayise account</a>
    </div> : null}
  </div>;
}
