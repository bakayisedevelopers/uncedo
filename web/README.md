# Uncedo Web App

This folder contains the React + Vite customer website for Uncedo.

## Purpose

- Public WhatsApp-focused landing page explaining that Uncedo bookings happen directly in WhatsApp without requiring an account, with a top-right `Book` button linking to `+27 60 523 9926`
- Bakayise sign-in and account creation through the account page, with a migration prompt for verified existing Uncedo sessions, auth-restoration-safe callback linking, automatic return after sign-in, and legacy account recovery (`/sign-in`, `/sign-up`, `/auth/bakayise/callback`, `/whatsapp-link`)
- Required international WhatsApp contact number during account creation; an existing account with a matching number is linked from WhatsApp only after its one-time, 24-hour link is opened
- Google sign-in and sign-up
- Authenticated customer profile completion using the shared `users/{uid}` profile
- Privacy policy & POPIA notice page
- Terms of service, payment & pricing policy, refund & cancellation policy, and data/location policy pages

## Stack

- React
- Vite
- React Router
- Firebase client SDK
- Tailwind CSS
- Motion-based UI transitions

## Scripts

```powershell
npm install
npm run dev
npm run build
npm run preview
```

## Environment

- Firebase client values are read from `VITE_FIREBASE_*` settings in `.env`.
- Bakayise broker calls use the separate central Firebase app configured with public `VITE_BAKAYISE_FIREBASE_*` values for `bakayise-company`; no client secret is used in the browser.
- The standalone admin console lives in `/admin` and uses a separate Firebase Hosting site.
- See [`../docs/BAKAYISE_UNCEDO_BROKER_SETUP.md`](../docs/BAKAYISE_UNCEDO_BROKER_SETUP.md) for project/origin mapping, central integration and IAM setup, callback routes, and account-link recovery behavior.

## Agent Notes

- Read `../AGENTS.md` before editing this folder.
- Read `../docs/skills/agent-codebase-guide.md` for the repo map.
- Use `../docs/skills/agent-developer-workflow.md` when changes affect deployment or release flow.
- Keep this README in sync with major route, service, or shell changes.
- Customer profile details are saved in Firestore at `users/{uid}`. Payment-card saving is also available on `/payment` (checked by default) for both signed-in and guest customers via Paystack reusable authorisations.
- Routes: `/` for the full-screen Instagram Reels-style service variation feed (`?service=<id>` deep-link support, South African contextual + device-local ML ranking saved in `localStorage` under `uncedo_web_device_ml_profile_v1`, live tabular Like/Share/Ask/Book counts via `serviceOptionStats` and `recordServiceReelEngagement`, live pricing via `getPublicServiceFeed`, and short-lived WhatsApp quote locks via `createWebFeedBookingLock` with direct Firestore catalog fallback), `/share` for per-service OpenGraph social link previews (`renderServiceSharePreview`) redirecting to `/` or `/services`, `/about` for the WhatsApp-first Uncedo overview, `/for-paystack` for the Paystack business activation walkthrough page streaming its demo video from Firebase (`platformMedia/paystack_demo`), `/policies` for the legal policies directory, `/services` (and `/browse` redirect) for the visual Pinterest-style masonry grid, `/sign-in`, `/sign-up`, `/whatsapp-link`, `/account`, `/payment`, `/privacy-policy`, `/terms`, `/payment-pricing-policy`, `/refund-policy`, and `/data-voice-policy`. `/whatsapp-link` consumes a one-time link delivered to the same WhatsApp chat and returns the user to Uncedo without requiring an email sign-in.

### Service recommendations

Reels and the WhatsApp service catalog use the same ranking implementation in
`functions/serviceRanking.mjs`. It combines decaying category, service and
option evidence, booking cadence, engagement fatigue and catalog popularity.
Feed option evidence is keyed to the displayed variation, with additional
hashed features for the catalog answer choices that define it. Dwell, likes,
shares, questions, booking clicks and confirmed WhatsApp bookings update those
signals. Browsing without an account works in browser storage; a short-lived
WhatsApp quote lock can carry a bounded variation preference summary. Signing
in syncs recent service interactions through the authenticated
`syncWebRecommendationProfile` callable. A verified WhatsApp customer link lets
each channel read the other's preferences. The website caches its last
successful ranking profile per account.

Release the Firestore rules and receipt TTL configuration, the updated Functions
(including the new callable and WhatsApp consumers), then the web build.
Lifecycle segments describe service interest, unfinished bookings, repeat timing
and inactivity. Marketing consent must be checked separately by any future sender.
