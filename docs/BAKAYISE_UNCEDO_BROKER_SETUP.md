# Bakayise account flow for Uncedo web apps

## Confirmed Firebase project and surfaces

Customer, Helpers, and Admin web apps share Firebase project `bakayise-uncedo-latest`. They use separate broker IDs so the central account can remember which surface was enabled.

| Surface | Broker product ID | Production origin | Hosting origin | Callback |
| --- | --- | --- | --- | --- |
| Customer | `bakayise-uncedo` | `https://uncedo.bakayise.com` | `https://bakayise-uncedo-latest.web.app` | `/auth/bakayise/callback` |
| Helpers | `bakayise-uncedo-helpers` | `https://helpers.bakayise.com` | `https://bakayise-uncedo-latest-helpers.web.app` | `/auth/bakayise/callback` |
| Admin | `bakayise-uncedo-admin` | `https://admin.uncedo.bakayise.com` | `https://bakayise-uncedo-latest-admin.web.app` | `/auth/bakayise/callback` |

The matching Firebase Hosting `*.firebaseapp.com` aliases are in the central callable origin allowlist. The three origins are distinct while their Firebase Auth and Firestore data remain in the shared Uncedo project.

## Automatic account connection

Uncedo preserves its existing customer, helper, and admin Auth identities and `users/{uid}` profiles. After email/password sign-in or signup, each web app signs into the central `bakayise-company` Auth project with the same credential. If that central identity is not present for the credential, it is created. The app asks the central callable to verify the recent central and product ID tokens and the matching email before it records the UID mapping.

A central account that uses another password or provider does not block Uncedo sign-in. The app leaves the product account unchanged and reports that the connection could not be made. It does not match or merge users from email alone. Konnector-style identity claims never grant an Uncedo role. Customer profile checks, helper onboarding, and server-issued admin claims remain in force.

## Bakayise sign-in from a product

The selected Uncedo surface sends its fixed product ID, random state, current origin, and sign-in or sign-up intent to `https://bakayise.com/account`. An unmapped sign-in cannot create a new product identity; an existing local product session must be verified or the user must explicitly choose sign-up. Bakayise returns a short-lived, one-use code to that surface's callback. The callback sends an existing signed-in product ID token when one is present, exchanges the code, and signs into the shared Uncedo Firebase project with a custom token. The server retains the existing product UID only after it verifies the token and same email; the app then still checks the proper customer/helper profile or admin claim.

Creating a Bakayise identity does not create customer, helper, or admin profiles in every Uncedo app. Customer/helper profile creation and admin access remain governed by their product-specific onboarding and permissions.

## Central setup still required

- Add the public `VITE_BAKAYISE_FIREBASE_*` configuration for project `bakayise-company` to the customer, helper, and admin builds.
- Add all three production domains, their Firebase Hosting domains, and their `firebaseapp.com` aliases to central Firebase Authentication authorized domains.
- Create enabled `productIntegrations` records for the three product IDs above, each with `firebaseProjectId: bakayise-uncedo-latest` and a token signer service account for the Uncedo project.
- Configure the cross-project token-signing permission for the central Functions runtime identity.

The central integration records and signing permission are not stored in this source repository. Without them, Bakayise SSO returns a setup-required message, while local Uncedo sign-in remains available.

## Local build variables

```dotenv
VITE_BAKAYISE_FIREBASE_API_KEY=
VITE_BAKAYISE_FIREBASE_AUTH_DOMAIN=
VITE_BAKAYISE_FIREBASE_PROJECT_ID=bakayise-company
VITE_BAKAYISE_FIREBASE_APP_ID=
```

These are public Firebase web configuration values. Do not put service-account credentials or token-signing material in the browser.
