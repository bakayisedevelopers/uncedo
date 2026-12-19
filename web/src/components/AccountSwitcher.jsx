import { useEffect, useState } from 'react';
import { ChevronDown, Loader2, UserRound } from 'lucide-react';
import { startBakayiseBrokerSignIn } from '../services/bakayiseBrokerService';

export default function AccountSwitcher({ user, returnTo = '/', productHref = '' }) {
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const identity = user?.firebaseUser || user;
  const [centralProfile, setCentralProfile] = useState(null);
  useEffect(() => {
    let active = true;
    if (typeof identity?.getIdTokenResult !== 'function') return () => { active = false; };
    void identity.getIdTokenResult().then(({ claims = {} }) => {
      if (active && claims.bakayiseUid) setCentralProfile({
        productUid: identity.uid,
        displayName: String(claims.bakayiseDisplayName || ''),
        email: String(claims.bakayiseEmail || ''),
        photoURL: String(claims.bakayisePhotoURL || ''),
      });
    }).catch(() => {});
    return () => { active = false; };
  }, [identity?.uid]);
  if (!identity) return null;
  const linkedProfile = centralProfile?.productUid === identity.uid ? centralProfile : null;
  const name = linkedProfile?.displayName || user?.profile?.fullName || user?.profile?.displayName || identity.displayName || identity.email || 'Bakayise account';
  const email = linkedProfile?.email || identity.email || user?.profile?.email || '';
  const photo = linkedProfile?.photoURL || identity.photoURL || user?.profile?.photoURL || '';
  const switchAccount = () => {
    setStarting(true);
    setError('');
    try { startBakayiseBrokerSignIn({ action: 'signin', returnTo, switchAccount: true }); }
    catch (reason) { setStarting(false); setError(reason?.message || 'Could not open the Bakayise account chooser.'); }
  };
  return <div className="relative">
    <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label="Open account menu" className="inline-flex h-10 items-center gap-2 rounded-full border border-emerald-200 bg-white p-1 pr-2 shadow-sm hover:border-emerald-400">
      <span className="grid h-8 w-8 place-items-center overflow-hidden rounded-full bg-emerald-100 text-sm font-bold text-emerald-900">{photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : (name[0]?.toUpperCase() || <UserRound className="h-4 w-4" />)}</span><span className="hidden max-w-28 truncate text-xs font-semibold text-zinc-800 sm:block">{name.split(/\s+/)[0]}</span><ChevronDown className="h-3.5 w-3.5 text-zinc-600" />
    </button>
    {open ? <div className="absolute right-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-zinc-200 bg-white p-3 text-zinc-900 shadow-xl">
      <div className="border-b border-zinc-100 px-2 pb-3"><p className="truncate text-sm font-semibold">{name}</p><p className="truncate text-xs text-zinc-500">{email}</p><p className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Bakayise account · Uncedo</p></div>
      <button type="button" onClick={switchAccount} disabled={starting} className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-3 py-2.5 text-xs font-bold text-white hover:bg-emerald-600 disabled:opacity-70">{starting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Switch account</button>
      {error ? <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{error}</p> : null}
      {productHref ? <a href={productHref} className="mt-1 block rounded-xl px-3 py-2 text-center text-xs font-semibold text-zinc-600 hover:bg-zinc-50">Uncedo account</a> : null}
      <a href="https://bakayise.com/account" target="_blank" rel="noreferrer" className="mt-2 block rounded-xl px-3 py-2 text-center text-xs font-semibold text-zinc-600 hover:bg-zinc-50">Manage Bakayise account</a>
    </div> : null}
  </div>;
}
