import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Download,
  ExternalLink,
  FileText,
  Film,
  LockKeyhole,
  Play,
  ShieldCheck,
} from 'lucide-react';
import MainLayout from '../layouts/MainLayout';
import { UNCEDO_WHATSAPP_BOOK_URL } from '../components/Navbar';
import { subscribeToPaystackDemoVideo } from '../services/paystackDemoService';

const VIDEO_CHAPTERS = [
  {
    id: 'catalog',
    timeLabel: '00:00',
    seconds: 0,
    title: 'Web service catalog',
    detail: 'Customer browses cleaning and household services with upfront ZAR pricing.',
  },
  {
    id: 'whatsapp',
    timeLabel: '01:22',
    seconds: 82,
    title: 'WhatsApp quote & intake',
    detail: 'Natural chat collects service answers, location pin, and calculates R634.00.',
  },
  {
    id: 'card_check',
    timeLabel: '04:21',
    seconds: 261,
    title: 'R1.00 Paystack check',
    detail: 'Hosted Paystack Checkout verifies the card, saves token, and refunds R1.00.',
  },
  {
    id: 'helper_pin',
    timeLabel: '06:13',
    seconds: 373,
    title: 'Helper match & PIN',
    detail: 'Helper accepts job (R480.50 payout) and verifies the 6-digit arrival PIN.',
  },
  {
    id: 'settlement',
    timeLabel: '07:58',
    seconds: 478,
    title: 'Auto-charge & split payout',
    detail: 'Job completes, Paystack settles R634.00, splits helper payout, and sends PDF receipt.',
  },
];

const BUSINESS_PILLARS = [
  {
    number: '01.',
    title: 'On-demand household marketplace',
    description:
      'Uncedo connects customers across South Africa with vetted local service providers ("helpers") for cleaning, laundry, dishwashing, yard care, and everyday home services.',
  },
  {
    number: '02.',
    title: 'Web discovery & WhatsApp booking',
    description:
      'Customers browse services with transparent pricing on uncedo.bakayise.com and complete bookings through an automated WhatsApp assistant without needing an account.',
  },
  {
    number: '03.',
    title: 'Verified in-person handover',
    description:
      'Once matched, the customer receives helper verification details and a 6-digit Arrival PIN in WhatsApp that the helper enters on-site before work begins.',
  },
  {
    number: '04.',
    title: 'Marketplace split settlement in ZAR',
    description:
      'Uncedo processes customer card payments in South African Rand (ZAR) via Paystack, settling the helper share via Paystack subaccounts/payouts and retaining the platform fee.',
  },
];

const PAYMENT_FLOW_STEPS = [
  {
    step: '01',
    title: 'Upfront quote & payment choice',
    seekSeconds: 205,
    seekLabel: '03:25 in video',
    summary:
      'After confirming location and service scope in WhatsApp, the customer receives a locked ZAR quote (e.g. R634.00) and chooses Saved Card, New Card, or Cash.',
  },
  {
    step: '02',
    title: 'R1.00 hosted Paystack card verification',
    seekSeconds: 261,
    seekLabel: '04:21 in video',
    summary:
      'For a new card, WhatsApp sends a one-time link to uncedo.bakayise.com/payment, opening Paystack Checkout for a temporary R1.00 authorization check that is immediately refunded.',
  },
  {
    step: '03',
    title: 'Service execution & server-side charge',
    seekSeconds: 478,
    seekLabel: '07:58 in video',
    summary:
      'No service total is deducted until the helper verifies arrival with the 6-digit PIN, completes the work, and submits completion—triggering server-side Paystack verification.',
  },
  {
    step: '04',
    title: 'Split payout & itemized PDF invoice',
    seekSeconds: 555,
    seekLabel: '09:15 in video',
    summary:
      'Paystack routes the helper payout (e.g. R480.50) to their verified bank account while retaining Uncedo’s platform fee, and WhatsApp delivers an itemized PDF receipt.',
  },
];

const PLAYBACK_SPEEDS = [1, 1.25, 1.5];

export default function PaystackDemoPage() {
  const videoRef = useRef(null);
  const playerSectionRef = useRef(null);
  const [demoData, setDemoData] = useState({
    videoUrl: '',
    fileName: '',
    title: 'End-to-end platform screen recording',
    description: 'Web catalog · WhatsApp booking · Paystack checkout & split payout',
  });
  const [isLoadingVideo, setIsLoadingVideo] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [activeChapterId, setActiveChapterId] = useState(VIDEO_CHAPTERS[0].id);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [videoPlaybackError, setVideoPlaybackError] = useState('');

  useEffect(() => {
    const unsubscribe = subscribeToPaystackDemoVideo(
      (next) => {
        setDemoData(next);
        setLoadError('');
        setVideoPlaybackError('');
        setIsLoadingVideo(false);
      },
      () => {
        setLoadError('Unable to load the walkthrough video feed right now.');
        setIsLoadingVideo(false);
      },
    );
    return () => unsubscribe();
  }, []);

  const hasVideo = Boolean(demoData?.videoUrl);

  const handleJumpToTime = (seconds, chapterId = '') => {
    if (chapterId) {
      setActiveChapterId(chapterId);
    }
    if (playerSectionRef.current) {
      playerSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    const videoEl = videoRef.current;
    if (!videoEl || !hasVideo) return;
    try {
      videoEl.currentTime = seconds;
      const playPromise = videoEl.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
    } catch {
      // Ignore seek errors before metadata finishes loading.
    }
  };

  const handleSetPlaybackRate = (rate) => {
    setPlaybackRate(rate);
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
  };

  const handleTimeUpdate = () => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    const current = Number(videoEl.currentTime || 0);
    let matched = VIDEO_CHAPTERS[0];
    for (const chapter of VIDEO_CHAPTERS) {
      if (current >= chapter.seconds) {
        matched = chapter;
      }
    }
    if (matched.id !== activeChapterId) {
      setActiveChapterId(matched.id);
    }
  };

  return (
    <MainLayout hideHelpers>
      <div className="bg-zinc-50/70 pb-20">
        {/* Hero Split: Business Context + Firebase-Hosted Walkthrough Video Player */}
        <section className="mx-auto max-w-7xl px-4 pt-10 sm:px-6 lg:px-8 lg:pt-14">
          <div className="grid items-stretch gap-10 lg:grid-cols-12 lg:gap-12">
            {/* Left Copy Column */}
            <div className="flex flex-col justify-between py-1 lg:col-span-6">
              <div>
                <p className="text-sm font-medium text-brand-dark">
                  Paystack Business Activation <span aria-hidden="true">·</span> South Africa (ZAR)
                </p>

                <h1
                  className="mt-4 max-w-2xl font-display font-extrabold tracking-tight text-zinc-950"
                  style={{
                    fontSize: 'clamp(2.25rem, 3.8vw, 3.35rem)',
                    lineHeight: 1.07,
                    textWrap: 'balance',
                  }}
                >
                  How Uncedo works and processes payments via Paystack.
                </h1>

                <p className="mt-5 max-w-xl text-base leading-7 text-zinc-600 sm:text-lg">
                  Uncedo is a South African on-demand marketplace connecting households with vetted
                  local helpers for cleaning, laundry, yard care, and everyday tasks. Customers
                  browse services online, book via WhatsApp, and pay securely in ZAR through
                  Paystack.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    disabled={!hasVideo}
                    onClick={() => handleJumpToTime(0, 'catalog')}
                    className="inline-flex min-h-[48px] items-center justify-center gap-2.5 whitespace-nowrap rounded-xl bg-brand-dark px-6 py-3.5 text-base font-bold text-white shadow-sm transition-colors duration-150 hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                    <span>{hasVideo ? 'Play walkthrough' : 'Walkthrough loading'}</span>
                  </button>

                  <Link
                    to="/"
                    className="inline-flex min-h-[48px] items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-zinc-300 bg-white px-5 py-3.5 text-base font-bold text-zinc-900 transition-colors duration-150 hover:border-zinc-400 hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
                  >
                    <span>Browse live catalog</span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden="true" />
                  </Link>
                </div>
              </div>

              <div className="mt-10 border-t border-zinc-200 pt-6">
                <dl className="grid grid-cols-3 gap-6">
                  <div>
                    <dt className="text-xs font-medium text-zinc-500">Currency</dt>
                    <dd className="mt-1 font-display text-lg font-bold text-zinc-950 tabular-nums">
                      ZAR
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-zinc-500">Card setup check</dt>
                    <dd className="mt-1 font-display text-lg font-bold text-zinc-950 tabular-nums">
                      R1.00 refunded
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-zinc-500">Settlement model</dt>
                    <dd className="mt-1 font-display text-lg font-bold text-zinc-950">
                      Split payout
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            {/* Right Column: Embedded Walkthrough Video from Firebase + Interactive Chapters */}
            <div
              ref={playerSectionRef}
              className="flex flex-col justify-between rounded-3xl border border-zinc-200 bg-white p-5 shadow-sm sm:p-6 lg:col-span-6 lg:h-full"
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-zinc-950">
                      {demoData.title}
                    </h2>
                    <p className="text-xs text-zinc-500">{demoData.description}</p>
                  </div>

                  <div
                    className="flex items-center gap-1 rounded-lg bg-zinc-100 p-1"
                    role="group"
                    aria-label="Playback speed"
                  >
                    {PLAYBACK_SPEEDS.map((rate) => {
                      const active = playbackRate === rate;
                      return (
                        <button
                          key={rate}
                          type="button"
                          disabled={!hasVideo}
                          onClick={() => handleSetPlaybackRate(rate)}
                          className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-semibold tabular-nums transition-colors disabled:opacity-50 ${
                            active
                              ? 'bg-white text-zinc-950 shadow-sm'
                              : 'text-zinc-600 hover:text-zinc-950'
                          }`}
                        >
                          {rate}x
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Video Player / Loading / Empty Container */}
                <div className="mt-4 overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-950">
                  {isLoadingVideo ? (
                    <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 p-6 text-center text-zinc-300">
                      <Film className="h-8 w-8 text-emerald-400" aria-hidden="true" />
                      <p className="text-sm font-semibold text-white">
                        Loading walkthrough video...
                      </p>
                      <p className="text-xs text-zinc-400">
                        Fetching latest recording from Firebase Storage.
                      </p>
                    </div>
                  ) : hasVideo ? (
                    <video
                      key={demoData.videoUrl}
                      ref={videoRef}
                      src={demoData.videoUrl}
                      controls
                      playsInline
                      preload="metadata"
                      onTimeUpdate={handleTimeUpdate}
                      onRateChange={() => {
                        if (videoRef.current) {
                          setPlaybackRate(videoRef.current.playbackRate);
                        }
                      }}
                      onError={() =>
                        setVideoPlaybackError(
                          'The video could not be streamed inline right now. Use the Download MP4 link below to view the recording.',
                        )
                      }
                      className="mx-auto aspect-[9/16] max-h-[460px] w-full bg-zinc-950 object-contain sm:aspect-video"
                    >
                      Your browser does not support embedded MP4 playback.
                    </video>
                  ) : (
                    <div className="flex aspect-video w-full flex-col items-center justify-center gap-2.5 p-8 text-center">
                      <Film className="h-8 w-8 text-zinc-500" aria-hidden="true" />
                      <p className="text-sm font-semibold text-white">
                        Walkthrough recording has not been published yet
                      </p>
                      <p className="max-w-sm text-xs leading-5 text-zinc-400">
                        An administrator can upload the screen recording from the Uncedo Admin
                        portal to stream it directly here.
                      </p>
                    </div>
                  )}
                </div>

                {loadError ? (
                  <p className="mt-3 text-xs font-medium text-amber-700" role="alert">
                    {loadError}
                  </p>
                ) : null}

                {videoPlaybackError ? (
                  <p className="mt-3 text-xs font-medium text-amber-700" role="alert">
                    {videoPlaybackError}
                  </p>
                ) : null}
              </div>

              {/* Chapter Seek Bar */}
              <div className="mt-5 border-t border-zinc-100 pt-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs font-semibold text-zinc-700">Jump to timestamp</p>
                  {hasVideo ? (
                    <a
                      href={demoData.videoUrl}
                      download={demoData.fileName || 'Uncedo-Paystack-Walkthrough.mp4'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-brand-dark hover:text-emerald-800 hover:underline hover:underline-offset-2"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Download MP4</span>
                    </a>
                  ) : null}
                </div>

                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {VIDEO_CHAPTERS.map((chapter) => {
                    const isActive = activeChapterId === chapter.id;
                    return (
                      <button
                        key={chapter.id}
                        type="button"
                        disabled={!hasVideo}
                        onClick={() => handleJumpToTime(chapter.seconds, chapter.id)}
                        className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                          isActive && hasVideo
                            ? 'border-emerald-300 bg-emerald-50/70 text-zinc-950'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50'
                        }`}
                      >
                        <span className="mt-0.5 shrink-0 font-mono text-xs font-semibold text-brand-dark tabular-nums">
                          {chapter.timeLabel}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-bold text-zinc-950">
                            {chapter.title}
                          </span>
                          <span className="mt-0.5 block line-clamp-1 text-[11px] text-zinc-500">
                            {chapter.detail}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Business Description & Nature of Payments */}
        <section className="mx-auto mt-16 max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mb-8 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-sm font-medium text-brand-dark">Business overview</p>
              <h2 className="mt-1 font-display text-3xl font-extrabold tracking-tight text-zinc-950">
                What Uncedo is and what payments we receive
              </h2>
            </div>
            <p className="max-w-md text-sm text-zinc-600">
              All Paystack transactions are ZAR customer payments for completed local household
              services or refundable card-verification checks.
            </p>
          </div>

          <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {BUSINESS_PILLARS.map((item) => (
              <article
                key={item.number}
                className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6"
              >
                <div>
                  <span className="font-display text-sm font-bold text-brand-dark tabular-nums">
                    {item.number}
                  </span>
                  <h3 className="mt-4 font-display text-lg font-bold text-zinc-950">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-zinc-600">{item.description}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        {/* Section 3: Detailed Payment Flow */}
        <section className="mx-auto mt-14 max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-3xl border border-zinc-200 bg-white p-7 sm:p-10">
            <div className="flex flex-col gap-3 border-b border-zinc-200 pb-6 md:flex-row md:items-end md:justify-between">
              <div>
                <p className="text-sm font-medium text-brand-dark">Payment architecture</p>
                <h2 className="mt-1 font-display text-3xl font-extrabold tracking-tight text-zinc-950">
                  How the Paystack payment flow works
                </h2>
              </div>
              <p className="text-sm text-zinc-600">
                Hosted checkout <span aria-hidden="true">·</span> Server-side verification{' '}
                <span aria-hidden="true">·</span> Subaccount splits
              </p>
            </div>

            <div className="mt-8 grid gap-8 md:grid-cols-2 lg:grid-cols-4">
              {PAYMENT_FLOW_STEPS.map((item, idx) => (
                <div
                  key={item.step}
                  className={`flex flex-col justify-between ${
                    idx > 0 ? 'lg:border-l lg:border-zinc-200 lg:pl-7' : ''
                  }`}
                >
                  <div>
                    <p className="font-display text-sm font-bold text-brand-dark tabular-nums">
                      Step {item.step}
                    </p>
                    <h3 className="mt-3 font-display text-lg font-bold text-zinc-950">
                      {item.title}
                    </h3>
                    <p className="mt-2.5 text-sm leading-6 text-zinc-600">{item.summary}</p>
                  </div>

                  <button
                    type="button"
                    disabled={!hasVideo}
                    onClick={() => handleJumpToTime(item.seekSeconds)}
                    className="mt-4 inline-flex items-center gap-1.5 self-start whitespace-nowrap text-xs font-bold text-brand-dark hover:text-emerald-800 hover:underline hover:underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="tabular-nums">Watch ({item.seekLabel})</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Section 4: Security Safeguards & Live Policies */}
        <section className="mx-auto mt-14 max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="rounded-3xl border border-zinc-200 bg-white p-7 sm:p-8 lg:col-span-7">
              <div className="flex items-center gap-2.5 text-brand-dark">
                <ShieldCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
                <h2 className="font-display text-xl font-bold text-zinc-950">
                  Card security &amp; reconciliation safeguards
                </h2>
              </div>

              <div className="mt-6 space-y-4 divide-y divide-zinc-100 text-sm leading-6 text-zinc-600">
                <div className="flex items-start gap-3 pt-1">
                  <LockKeyhole className="mt-1 h-4 w-4 shrink-0 text-brand-dark" aria-hidden="true" />
                  <p>
                    <span className="font-semibold text-zinc-950">No card data in chat:</span>{' '}
                    Customers never type card numbers or CVVs into WhatsApp. New cards are
                    captured strictly on Paystack&apos;s hosted Checkout page via our{' '}
                    <span className="font-mono text-xs text-zinc-800">/payment</span> web view.
                  </p>
                </div>
                <div className="flex items-start gap-3 pt-4">
                  <FileText className="mt-1 h-4 w-4 shrink-0 text-brand-dark" aria-hidden="true" />
                  <p>
                    <span className="font-semibold text-zinc-950">
                      Automatic receipts &amp; helper ledger:
                    </span>{' '}
                    Every settled charge is verified against the Paystack API server-side for exact
                    reference, ZAR amount, and currency before issuing an itemized PDF invoice to
                    the customer and updating the helper&apos;s payout ledger.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-3xl border border-zinc-200 bg-white p-7 sm:p-8 lg:col-span-5">
              <div>
                <h2 className="font-display text-xl font-bold text-zinc-950">
                  Public platform links &amp; policies
                </h2>
                <p className="mt-2 text-sm text-zinc-600">
                  Review our live customer storefront and published legal policies below.
                </p>

                <ul className="mt-5 space-y-2.5 text-sm font-semibold">
                  <li>
                    <Link
                      to="/"
                      className="inline-flex items-center gap-1.5 text-brand-dark hover:text-emerald-800 hover:underline hover:underline-offset-2"
                    >
                      <span>Customer Service Catalog (uncedo.bakayise.com)</span>
                      <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/payment-pricing-policy"
                      className="inline-flex items-center gap-1.5 text-zinc-800 hover:text-brand-dark hover:underline hover:underline-offset-2"
                    >
                      <span>Payment &amp; Pricing Policy</span>
                      <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/refund-policy"
                      className="inline-flex items-center gap-1.5 text-zinc-800 hover:text-brand-dark hover:underline hover:underline-offset-2"
                    >
                      <span>Refund &amp; Cancellation Policy</span>
                      <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                    </Link>
                  </li>
                  <li>
                    <Link
                      to="/terms"
                      className="inline-flex items-center gap-1.5 text-zinc-800 hover:text-brand-dark hover:underline hover:underline-offset-2"
                    >
                      <span>Terms of Service &amp; Privacy Policy</span>
                      <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                    </Link>
                  </li>
                </ul>
              </div>

              <div className="mt-6 border-t border-zinc-100 pt-4">
                <a
                  href={UNCEDO_WHATSAPP_BOOK_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-dark hover:text-emerald-800 hover:underline hover:underline-offset-2"
                >
                  <span>Test WhatsApp booking assistant (+27 60 523 9926)</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>
      </div>
    </MainLayout>
  );
}
