# Uncedo Customer App

This folder contains the Expo React Native app for the customer experience, with legacy student screens kept where the academic flow still exists.

## Purpose

- Student authentication and onboarding
- Class request creation and tracking
- Customer route-based helper tracking during active service requests
- Active service tracking reads the Realtime Database `liveTracking/serviceRequests/{requestId}` node as the live map source from helper acceptance through completion or cancellation.
- Customer service-request chat with guided intake, media references, and saved chat history for legacy or history flows
- Customer home discovery feed with ranked service tiles, full-catalog search overlay, helper work photos, and optional category personalization
- Customer home discovery feed with recommendation ranking from recorded activity, full-catalog search overlay, helper work photos, and optional category personalization
- Customer service selection details flow that collects required answers, calculates the live quote, and then submits directly into helper matching and tracking, with automatic category backfill when a customer selects a service from a new category and live Firestore-backed custom services or bundles
- Customer-side service cancellation now applies the cancellation rules in-app, updates Firestore and live tracking directly, and calls the backend only for secure post-assignment cancellation billing
- On-site service & price adjustment confirmation inside `ServiceRequestTrackingScreen.js` provides an in-app Confirm / Keep-original fallback alongside interactive WhatsApp confirmation when a helper proposes updated service details or negotiated pricing on-site
- Session room entry and live session flow
- Wallet, payment methods, and billing follow-up
- Student/customer profile, service-category preferences, and notifications

## Stack

- Expo
- React Native
- Firebase client SDK
- React Native WebView
- Maps and location services
- Speech and media helpers

## Scripts

```powershell
npm install
npm run start
npm run android
npm run ios
npm run web
```

`npm run start`, `npm run android`, `npm run ios`, and `npm run web` now auto-run the Google Maps key preparation script before Expo starts so local map builds do not keep the native placeholder key.

## Key Folders

- `src/screens/student/` and `src/screens/customer/`
- `src/components/student/` and `src/components/customer/`
- `src/services/`
- `src/services/customerServiceMediaService.js`
- `src/services/customerServiceDiscoveryService.js`
- `src/services/customerRecommendationService.js`
- `src/navigation/`
- `scripts/`

## Agent Notes

- Read `../AGENTS.md` before editing this folder.
- Read `../docs/skills/agent-codebase-guide.md` for the repo map.
- Use `../docs/skills/agent-developer-workflow.md` when builds or release APKs are involved.
- Keep the customer marketplace flows aligned across mobile surfaces unless a native limitation forces a difference.
- The customer discovery feed, service selection, and intake question flow read the shared `serviceCatalog` collection so customers can request admin-approved services, including admin-created bundle services with backend-priced quotes.
- Customer recommendation signals are stored in `customerServiceEvents` and `customerRecommendationProfiles`, with Firestore-triggered aggregation in `functions/index.js`.
- Navigation is implemented in `src/navigation/RootNavigator.js`, including the custom route history used for Android hardware back behavior and mobile system-bar insets.

## Phase 0 rewards foundation

The customer app now submits service-request ratings through the trusted `submitServiceRequestRating` Cloud Function instead of updating another user's rating aggregate from the client. Read-only reward helpers live in `src/services/rewards/rewardClientService.js` for reward accounts, transactions, reward configuration, rating summaries, membership, helper mastery, and referral-code operations. Full rewards dashboards are intentionally deferred.
