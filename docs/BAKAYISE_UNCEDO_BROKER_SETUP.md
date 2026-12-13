# Bakayise central account broker for Uncedo web

This change uses Firebase custom-token handoff through `https://bakayise.com/account`. It does not add OIDC to Uncedo and does not move Uncedo Auth, Firestore, Storage, roles, or onboarding into the central project. Native apps remain on their existing authentication flows.

## Confirmed project and hosting map

The customer, helper, and admin browser `.env` files present in this workspace all set `VITE_FIREBASE_PROJECT_ID=bakayise-uncedo-latest`. `.firebaserc` and `firebase.json` also target the `bakayise-uncedo-latest` Firebase project. The three hosting sites are separate sites within that project, not separate Firebase Auth projects.

| Browser surface | Product Firebase project | Hosting site | Production callback origin |
| --- | --- | --- | --- |
| Customer web (`web/`) | `bakayise-uncedo-latest` | `bakayise-uncedo-latest` | `https://uncedo.bakayise.com/auth/bakayise/callback` |
| Helper web/PWA (`helpers-web/`) | `bakayise-uncedo-latest` | `bakayise-uncedo-latest-helpers` | `https://helpers.bakayise.com/auth/bakayise/callback` |
| Admin web (`admin/`) | `bakayise-uncedo-latest` | `bakayise-uncedo-latest-admin` | `https://admin.uncedo.bakayise.com/auth/bakayise/callback` |

The admin custom origin above is visible in the supplied admin screenshot; it is not declared in the repository. The Firebase Hosting origin `https://bakayise-uncedo-latest-admin.web.app/auth/bakayise/callback` is also available from the checked-in Hosting site configuration. Confirm which admin origin the central account hub should use in production before creating its integration record.

Existing `** -> /index.html` Hosting rewrites make the callback path reachable on all three sites. The callback paths are also handled by each app's router.

## Product integration registry change required

The shared broker contract names `bakayise-uncedo` as the Uncedo product ID. That ID is used by the customer app. The helper and admin apps have different callback origins, so they use distinct IDs in this repo:

| Surface | Broker product ID | Product project ID | Callback URL |
| --- | --- | --- | --- |
| Customer | `bakayise-uncedo` | `bakayise-uncedo-latest` | `https://uncedo.bakayise.com/auth/bakayise/callback` |
| Helpers | `bakayise-uncedo-helpers` | `bakayise-uncedo-latest` | `https://helpers.bakayise.com/auth/bakayise/callback` |
| Admin | `bakayise-uncedo-admin` | `bakayise-uncedo-latest` | Choose the confirmed admin origin above |

The central registry currently needs an explicit contract/allowlist extension for `bakayise-uncedo-helpers` and `bakayise-uncedo-admin`; do not route multiple origins through `bakayise-uncedo`. For each approved ID, the central project needs a server-controlled `productIntegrations/{productId}` record containing the verified product Firebase project ID, approved callback URL, and custom-token signer configuration. All three integrations point to the same confirmed Uncedo project, but each has an origin-specific callback. The central service must keep the product ID, project ID, signer, and callback mapping server-controlled.

All three browser surfaces share one Auth project and the same `users/{uid}` namespace. The broker contract says a new product token uses the Bakayise UID, so the same central identity can resolve to the same Uncedo UID across customer, helper, and admin sites. The current product code therefore stops if that UID already has a profile that does not qualify for the selected surface; it does not silently add another role or rewrite profile data. Before enabling the helper/admin integration records, the Uncedo owner and central team must confirm the intended same-person role model and central UID mapping. If a person needs separate local accounts for customer and helper roles, that requires an approved per-surface UID mapping or a server-controlled migration design; the browser flow does not infer or merge accounts.

## Build environment

Each Vite app needs these public Firebase web config values in its build environment, in addition to its existing `VITE_FIREBASE_*` product values:

```dotenv
VITE_BAKAYISE_FIREBASE_API_KEY=...
VITE_BAKAYISE_FIREBASE_AUTH_DOMAIN=bakayise-company.firebaseapp.com
VITE_BAKAYISE_FIREBASE_PROJECT_ID=bakayise-company
VITE_BAKAYISE_FIREBASE_APP_ID=...
```

These are public Firebase web configuration fields. The central Firebase Auth app and Functions client are initialized separately from the product Auth instance, and central callables use `us-central1`. Do not put a service-account key, token-signing secret, or other private credential in Vite variables or Git.

## Central account page behavior

1. A product creates a 256-bit random `state` using `crypto.getRandomValues`, stores it in `sessionStorage`, and opens `https://bakayise.com/account?product=<productId>&state=<state>`.
2. After the user signs in and enables the selected product, the hub redirects to that integration's callback with a one-use `code` (five-minute expiry) and the same `state`.
3. The callback compares the returned state with the pending session state before calling central `exchangeProductSignIn({ productId, code })`. It removes the callback query immediately, keeps the code out of logs/storage/analytics, signs in to the local Uncedo project with the returned custom token, and checks that a linked UID is unchanged.
4. New customer accounts run the existing customer profile bootstrap and provide the required international WhatsApp contact number before handoff. New helper accounts explicitly run helper profile creation and then the existing helper onboarding. No product account is created in another surface. Admin sign-in requires the existing server-issued admin claim; central identity alone cannot grant admin access.

For account linking, the user must freshly reauthenticate to the exact local Uncedo account first. The product obtains that account's Firebase ID token and calls central `startProductLink({ productId, legacyIdToken })`; it sends the returned one-use `linkCode` in the central URL fragment, never the query string. The customer app keeps its required WhatsApp contact number in product-origin `sessionStorage` during signup and submits it to Uncedo after sign-in; the number is not sent to the account hub. The current product implementation includes the pending `state` alongside the link code in the fragment. After the central page confirms linking, it must return to the original callback path with the same `state` and no sign-in `code`; the product callback validates that state and confirms that the same local UID is still signed in. That return is a status handoff only and does not claim a link succeeded unless the hub completed its confirmation. The hub must preserve and echo this state for the return.

If the local UID no longer matches, a central code is invalid/expired, or a central identity is already linked elsewhere, the app stops without merging, rewriting records, or changing local roles. Existing email/password, Google, and WhatsApp sign-in remain available during migration.

## IAM and central configuration still required

- Create/approve the three product integration records above in `bakayise-company` after confirming product IDs and the admin callback origin.
- Configure each custom-token signer server-side and grant the central Functions service identity the cross-project IAM permission needed to mint custom tokens in `bakayise-uncedo-latest`.
- The central callable must validate the legacy product ID token against the server-mapped Uncedo project before linking; do not accept a client UID, role, project ID, or callback URL as authority.
- Use the verified central OIDC issuer and subject as the cross-product identity key. Keep `bakayiseUid`, `bakayiseDisplayName`, and `bakayiseEmail` identity claims separate from Uncedo product authorization. Existing admin claims, customer/helper profiles, and Firestore rules remain authoritative.
- Verify the central project's one-use code TTL (five minutes), exchange replay protection, link-code expiry, and callback allowlist.

No Firebase Console configuration or deployment was performed from this repository change. Until the registry/IAM setup is completed and verified, central sign-in is expected to return a setup-required error.

## Duplicate-account recovery

Linking preserves the existing Uncedo Firebase UID and its associated records. It does not combine two Uncedo UIDs. A same-product duplicate requires fresh proof of control of both accounts and a trusted, auditable server-side migration. The current repo does not implement that merge. Before such a migration, inventory `users/{uid}`, service request/customer/helper records, wallet and payment records, WhatsApp identity links and histories, recommendations, helper service offerings, agreements, onboarding uploads, and any UID-keyed subcollections. Conflicts in financial, identity, or role records need an explicit support decision; leave both accounts untouched until that is approved.
