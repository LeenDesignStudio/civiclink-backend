# 02 — Roles, Permissions and Access Rules

This is the authorization contract for CivicLink Phase 1. Code in `src/authz/permissions.ts` must
match this file exactly, and `test/authz-matrix.test.ts` is generated from the matrix in section 3.
Operation-level mapping (which GraphQL operation needs which permission) is in
`05-API-OPERATIONS.md`, column "Permission".

Default rule: **everything is denied unless this document allows it.**

---

## 1. Principals (who can call the API)

| Principal | How they authenticate | Notes |
|---|---|---|
| **Anonymous** | none | Any visitor. Can use every public feature; discovery never requires sign-in (SOW A3). |
| **Resident** | Google, Apple, or email and password → access JWT + rotating refresh token | One per person. Sub-states below change what they may do. |
| **Admin — Admin / Staff** | Email + password → admin session cookie | Maintains civic data, reviews corrections, and sends alerts. Sources are view only. |
| **Admin — Super Admin** | same | Everything Admin / Staff can do, plus sources, jurisdiction retire, and Admin Users. |
| **System** | internal only (worker process, verified Stripe webhook) | Never reachable from GraphQL. |

Resident sub-states (checked on every request):

| Sub-state | Condition | Allowed |
|---|---|---|
| `ACTIVE` + terms accepted | normal | All resident permissions |
| Terms not accepted (new account or Terms version changed) | `users.terms_version` ≠ current | Public operations + `me`, `acceptTerms`, `signOut` only. Others → `TERMS_REQUIRED` |
| `PENDING_DELETION` | deletion requested, within 30 days | Public operations + `me`, `restoreAccount`, `signOut` only. Others → `ACCOUNT_PENDING_DELETION` |
| `DELETED` | purged | Cannot sign in (`ACCOUNT_DELETED`); sessions revoked |

A request carries exactly one principal. An admin session never grants resident abilities and vice versa;
QubaLink staff who want resident features use a normal resident account.

---

## 2. Permission catalogue

### Public (granted to every principal, including Anonymous)
| Permission | Allows |
|---|---|
| `public.civic:read` | Civic Card by lookup token, office/official profiles, services and resources, service categories |
| `public.lookup:create` | Resolve a location (address, ZIP, city+state, device coordinates), reverse geocode |
| `public.plans:read` | Read active subscription plans (pricing page) |
| `public.contact:create` | Submit the contact form (Turnstile + rate limit) |
| `public.legal:read` | Read current Terms / Privacy versions |

### Resident (self only — every one of these is limited to the caller's own records)
| Permission | Allows |
|---|---|
| `self.profile:read` | Read own profile, consent state, subscription summary, unread count, privacy and sharing choices; export own data (`requestMyDataExport`) |
| `self.profile:update` | Update display name and marketing opt-in; accept Terms/Privacy |
| `self.session:manage` | Sign out this device; sign out everywhere |
| `self.account:delete` | Request account deletion; restore within 30 days |
| `self.locations:manage` | List, save, relabel, set default, delete own saved locations |
| `self.follows:manage` | List, follow, unfollow offices/officials, institutions and districts; save, unsave and list saved services |
| `self.notifications:manage` | Read, mark read, delete own notifications; read/update own preferences; register/remove own push subscriptions; send a test notification to self |
| `self.corrections:create` | Submit a data-correction request |
| `self.corrections:read` | List own corrections and their status/dismiss reason |
| `self.billing:manage` | Read own subscription and invoices; create Stripe Checkout and Portal sessions for self |

### Admin
| Permission | Allows |
|---|---|
| `admin.dashboard:read` | Admin home: tiles, totals, needs-attention, recently edited, pilot coverage, global search, and the activity bell |
| `admin.civic:read` | Read jurisdictions, offices, officials, terms, services, categories, sources, source runs, pending source changes — including RETIRED records and source record URLs |
| `admin.civic:write` | Create/update jurisdictions (metadata only), offices, office addresses, officials, office terms, services, service categories; set freshness overrides; tick "notify followers" on a record update |
| `admin.civic:retire` | Retire (and un-retire) offices, officials, and services. Jurisdiction retire and restore are Super Admin only |
| `admin.source:write` | Create/update sources (name, URLs, method, schedule, freshness days, active) |
| `admin.source:run` | Trigger an on-demand source refresh |
| `admin.source:decide` | Accept/reject pending source changes from page collection |
| `admin.correction:read` | Read the corrections queue and correction detail (submitter shown by display name only) |
| `admin.correction:resolve` | Assign, mark in review, apply (with source), dismiss (with reason), add internal notes |
| `admin.alert:read` | Read alerts and delivery statistics |
| `admin.alert:write` | Create/edit/delete **draft** alerts, preview, send a test to self |
| `admin.alert:send` | Send an alert to followers (irreversible) |
| `admin.changelog:read` | Read change history of any civic record / correction / alert / admin user |
| `admin.users:read` | List admin users |
| `admin.users:manage` | Invite admin, change role, deactivate/reactivate admin |
| `admin.resident:read` | On a civic card, list registered residents whose lookup overlaps that place: display name, email, registration time, and account status. The lookup label and street stay hidden |
| `admin.resident:impersonate` | Open a resident session for an active resident on that civic card, and end it to return to the Super Admin session |
| `admin.cms:write` | Edit the public landing page: headings, section images, feature copy, FAQs, and the event cards shown on the home page, and deploy that web checkout |

### System (worker / webhook only)
| Permission | Allows |
|---|---|
| `system.pipeline:run` | Run source collectors; write civic records and pending changes; write source runs |
| `system.notifications:deliver` | Fan out notifications and deliver email/push; update delivery status |
| `system.billing:sync` | Apply verified Stripe webhook events; sync plans from Stripe |
| `system.retention:run` | Delete expired lookups, sessions, and Stripe events; purge accounts past their restore window; delete admin activity older than 30 days |
| `system.locations:reresolve` | Nightly re-resolution of saved locations; link checks on services/websites |

---

## 3. Role → permission matrix

`●` = granted, blank = denied. Public permissions are granted to every row and omitted.

| Permission | Resident | Admin / Staff | Super Admin | System |
|---|:-:|:-:|:-:|:-:|
| `self.profile:read` | ● | | | |
| `self.profile:update` | ● | | | |
| `self.session:manage` | ● | | | |
| `self.account:delete` | ● | | | |
| `self.locations:manage` | ● | | | |
| `self.follows:manage` | ● | | | |
| `self.notifications:manage` | ● | | | |
| `self.corrections:create` | ● | | | |
| `self.corrections:read` | ● | | | |
| `self.billing:manage` | ● | | | |
| `admin.dashboard:read` | | ● | ● | |
| `admin.civic:read` | | ● | ● | |
| `admin.civic:write` | | ● | ● | |
| `admin.civic:retire` | | ● | ● | |
| `admin.source:write` | | | ● | |
| `admin.source:run` | | | ● | |
| `admin.source:decide` | | | ● | |
| `admin.correction:read` | | ● | ● | |
| `admin.correction:resolve` | | ● | ● | |
| `admin.alert:read` | | ● | ● | |
| `admin.alert:write` | | ● | ● | |
| `admin.alert:send` | | ● | ● | |
| `admin.changelog:read` | | ● | ● | |
| `admin.users:read` | | | ● | |
| `admin.users:manage` | | | ● | |
| `admin.resident:read` | | | ● | |
| `admin.resident:impersonate` | | | ● | |
| `admin.cms:write` | | | ● | |
| `system.pipeline:run` | | | | ● |
| `system.notifications:deliver` | | | | ● |
| `system.billing:sync` | | | | ● |
| `system.retention:run` | | | | ● |
| `system.locations:reresolve` | | | | ● |

---

## 4. What each role CAN and CANNOT do

### Anonymous visitor
**Can**
- Search by full address, ZIP, city+state, or device coordinates and get a lookup token (rate limited 30 / 10 min / IP).
- View the Civic Card for any lookup token, office and official profiles, services and resources. Each office and official shows the source name, last-updated date, and freshness. The source record URL is admin-only.
- Read pricing plans and current legal document versions; submit the contact form (Turnstile, 5 / hour / IP).
- Start Google/Apple sign-in with an intent (save / follow / report / subscribe / notifications).

**Cannot**
- Save locations, follow, set notification preferences, report corrections, subscribe (→ `UNAUTHENTICATED`; the client opens the sign-in sheet).
- See any other user's data, any admin data, `source_record_url`, retired records, or anything in `admin*` operations.
- Call any mutation except `submitContactMessage` (location resolution is a query).

### Resident
**Can** (always only on their own records)
- Everything Anonymous can.
- Accept Terms/Privacy; update display name and product-update opt-in; read own profile.
- Save up to the plan limit of locations (default 5), label Home/Work/Other, set one default, rename, delete.
- Follow up to the plan limit (default 50) offices/officials; unfollow.
- Read, mark read, delete own notifications; set channel preferences (in-app locked on); register/remove push subscriptions for own devices; send a test notification to self.
- Submit corrections (10 / day; one open request per entity+field); see own corrections with status and dismiss reason.
- Start Stripe Checkout and open the Stripe Portal for self; read own subscription and invoices.
- Sign out this device / everywhere; request account deletion; restore within 30 days.

**Cannot**
- Read or change any other resident's data — any attempt with another resident's id returns `NOT_FOUND`.
- See who else follows an office, other residents' corrections, or any admin-only field (internal notes, assignee, change log).
- Call any `admin*` operation (→ `FORBIDDEN`).
- Change their email or sign-in provider (it comes from Google, Apple, or the address used at signup).
- Bypass plan limits, the correction daily limit, or the duplicate-open-correction rule.
- Do anything other than `me`, `restoreAccount`, `signOut` while `PENDING_DELETION`; anything other than `me`, `acceptTerms`, `signOut` until Terms are accepted.

### Admin — Admin / Staff
**Can**: open admin home, including search and the activity bell; read every civic record (incl. retired) and sources; create and edit jurisdictions, offices, officials, and services; retire and reactivate offices, officials, and services; review corrections; create and send alerts; read change history; open My Profile and change their own password.
**Cannot**: retire or restore a jurisdiction (`FORBIDDEN`); add, edit, pause, or retire sources; accept or reject pending source changes (`admin.source:decide`, pending QubaLink confirmation — docs/08 section 28 item 7); open Admin Users; edit the public landing page; export CSV; change their own role or status; hard-delete anything; draw or upload boundary geometry.

### Admin — Super Admin
**Can**: everything Admin / Staff can, plus retire and restore jurisdictions; add, edit, pause, and retire sources; accept or reject pending source changes (pending QubaLink confirmation — docs/08 section 28 item 7); export CSV; invite admins (any unique email, name, and role) and resend the invite; change another admin's name or role; send a password reset; deactivate and reactivate admins. Deactivation revokes that admin's sessions. Admin users are never deleted. On a civic card, list the registered residents whose lookup overlaps that place (display name, email, registration time, account status) and open a resident session for an active one, then end that session to return here. Edit the public landing page copy, including headings, images, FAQs, and the event cards shown on the home page, and deploy that web checkout.
**Cannot**: demote or deactivate the last active Super Admin (`LAST_SUPER_ADMIN`); change their own role or deactivate themselves (`SELF_ROLE_CHANGE`); read resident PII outside that civic-card list (see section 5); impersonate a resident who is not an active match on that civic card; edit or delete the change log; hard-delete civic records or admin users.

### System
**Can**: run collectors and write civic data/pending changes; deliver notifications; apply verified Stripe events; run retention and purge; re-resolve saved locations; check links.
**Cannot**: be invoked through GraphQL or any unauthenticated route. Stripe processing runs only after signature verification.

---

## 5. Data visibility rules (field level)

| Data | Anonymous | Resident (own) | Resident (others') | Any admin | System |
|---|---|---|---|---|---|
| Civic records (active) | ✓ | ✓ | — | ✓ | ✓ |
| Retired civic records, `source_record_url`, freshness note | ✗ | ✗ | — | ✓ | ✓ |
| Resident email | ✗ | ✓ | ✗ | Super Admin only, on the civic-card resident list | ✓ (delivery only) |
| Resident display name | ✗ | ✓ | ✗ | ✓ on corrections they submitted, and on the civic-card resident list for Super Admin | ✓ |
| Saved locations, lookups with user id | ✗ | ✓ | ✗ | Super Admin sees only that a registered account matches the civic card's jurisdictions. The stored label and street stay hidden | ✓ (re-resolve) |
| Follows | ✗ | ✓ | ✗ | counts only (followers per office) | ✓ (fan-out) |
| Notifications, preferences, push tokens | ✗ | ✓ | ✗ | ✗ (alert stats are aggregates) | ✓ |
| Corrections | ✗ | ✓ own (no internal notes/assignee) | ✗ | ✓ incl. notes | ✓ |
| Subscriptions, invoices, Stripe ids | ✗ | ✓ own (no Stripe ids) | ✗ | ✗ | ✓ |
| Sessions, IP hashes | ✗ | ✗ (only "signed in on N devices" count) | ✗ | ✗ | ✓ (retention) |
| Admin users list | ✗ | ✗ | ✗ | Super Admin only | ✗ |
| Change log | ✗ | ✗ | ✗ | ✓ | write only |

---

## 6. Audit

Every admin mutation and every system write to civic data appends a `change_log` row in the same
transaction: `actor_type` (ADMIN / SYSTEM / SOURCE / RESIDENT), `actor_id` (admin id or null),
`entity_type`, `entity_id`, `action`, `before`, `after` (changed non-secret fields only), `request_id`.
Resident-originated entries (e.g. correction submitted) use `actor_type = RESIDENT` and `actor_id = NULL`
so account purge never needs to modify the log. The table is append-only (DB trigger + revoked grants).

Logged admin actions include: sign-in success/failure, admin invited/invite resent/user updated/password reset sent/role changed/deactivated,
every civic create/update/retire, freshness override, source change accept/reject, source run triggered,
correction assigned/applied/dismissed, alert created/edited/sent, activity marked read (`admin.activity_read`),
CSV export (list + filter, not contents).
