# Bakayise account flow for Uncedo web apps

## Confirmed Firebase project and surfaces

Customer, Helpers, and Admin web apps share Firebase project `bakayise-uncedo-latest`. They use separate broker IDs so the central account can remember which surface was enabled.

| Surface | Broker product ID | Production origin | Hosting origin | Callback |
| --- | --- | --- | --- | --- |
| Customer | `bakayise-uncedo` | `https://uncedo.bakayise.com` | `https://bakayise-uncedo-latest.web.app` | `/auth/bakayise/callback` |
| Helpers | `bakayise-uncedo-helpers` | `https://helpers.bakayise.com` | `https://bakayise-uncedo-latest-helpers.web.app` | `/auth/bakayise/callback` |
| Admin | `bakayise-uncedo-admin` | `https://admin.uncedo.bakayise.com` | `https://bakayise-uncedo-latest-admin.web.app` | `/auth/bakayise/callback` |

The matching Firebase Hosting `*.firebaseapp.com` aliases are in the central callable origin allowlist. The three origins are distinct while their Firebase Auth and Firestore data remain in the shared Uncedo project.

## Automatic background account connection

Uncedo preserves its existing customer, helper, and admin Auth identities and `users/{uid}` profiles. When a verified product session is restored or created, the matching web app sends a refreshed Uncedo ID token to `connectAuthenticatedProductSession`. It does not send a product password or Google credential to central Auth.

The central function verifies the token against `bakayise-uncedo-latest` and requires a verified email. If a central Auth identity already exists for that email, it records the existing UID mapping. If not, it stores a server-only pending product UID keyed by a hash of the verified email. When the person later creates or opens the shared account, the central handoff consumes the pending mapping and preserves the original Uncedo UID. Customer, helper, and admin surfaces use separate product IDs even though they share one Firebase project.

Connection errors do not block existing Uncedo access or modify roles. Different legacy passwords are not copied or changed; central sign-in uses product-scoped custom tokens after mapping. Accounts with different verified email addresses or conflicting UID mappings require a separate account recovery decision. Customer profile checks, helper onboarding, and server-issued admin claims remain in force.

## Shared account handoff from a product

The selected Uncedo surface sends its fixed product ID, random state, current origin, and sign-in or sign-up intent to `https://bakayise.com/account`. The central handoff consumes any pending verified product UID before it issues a short-lived, one-use code. The callback checks state, exchanges the code, and signs into the shared Uncedo Firebase project with a custom token. The app then checks the proper customer/helper profile or server-issued admin claim.

Creating a Bakayise identity does not create customer, helper, or admin profiles in every Uncedo app. Customer/helper profile creation and admin access remain governed by their product-specific onboarding and permissions.

## Central setup still required

- Add the public `VITE_BAKAYISE_FIREBASE_*` configuration for project `bakayise-company` to the customer, helper, and admin builds.
- Add all three production domains, their Firebase Hosting domains, and their `firebaseapp.com` aliases to central Firebase Authentication authorized domains.
- Create enabled `productIntegrations` records for the three product IDs above, each with `firebaseProjectId: bakayise-uncedo-latest` and a token signer service account for the Uncedo project.
- Configure the cross-project token-signing permission for the central Functions runtime identity.

The central Functions deployment must include `connectAuthenticatedProductSession`, `beginProductSignIn`, and `exchangeProductSignIn`. Deploy that callable before these product clients. The enabled central integration records and cross-project token-signing permission remain required for the three Uncedo product IDs.

## Local build variables

```dotenv
VITE_BAKAYISE_FIREBASE_API_KEY=
VITE_BAKAYISE_FIREBASE_AUTH_DOMAIN=
VITE_BAKAYISE_FIREBASE_PROJECT_ID=bakayise-company
VITE_BAKAYISE_FIREBASE_APP_ID=
```

These are public Firebase web configuration values. Do not put service-account credentials or token-signing material in the browser.
