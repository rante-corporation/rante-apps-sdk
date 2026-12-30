# Lifecycle events

Rante can tell your app's server when something changes for an installation of your app: a tenant installed it,
approved what a new version needs, turned it off or on, chose who can use it, or removed it; the app's data at Rante
was closed or deleted; or someone who could use the app left the tenant. Each change is an HTTPS `POST` to an address
you register. The body is a Security Event Token ([RFC 8417](https://www.rfc-editor.org/rfc/rfc8417)) that Rante
signs, pushed as [RFC 8935](https://www.rfc-editor.org/rfc/rfc8935) describes.

These are messages to your server. They are not the `theme.changed` and `context.changed` events the host sends to
your frame ([protocol.md](protocol.md#events)).

## When you want them

Register for events when your app keeps its own state per tenant on its own server: accounts, settings, copies of
data, licences, scheduled work. Events let you set a tenant up when it installs the app, pause work while the app is
turned off, delete a person's data when they leave, and delete your copy after the app is removed.

- Bundle and external apps can both register. A bundle app with no server of its own registers nothing and receives
  nothing.
- Events are optional. Nothing in Rante waits for them.
- Events belong to your app's Marketplace listing. An app with no listing has no events.

**Events are not access control.** Rante still decides access at every sign-in, frame load and grant lookup, and your
API still checks the token of every request ([tokens.md](tokens.md)). Never grant access because of an event, and
never keep access only because no removal event has arrived yet. When someone joins or leaves a group or org unit that
may use the app, their access changes with no event at all.

## Server SDKs

Each server SDK has a `RanteEventVerifier` that makes every check on this page, a helper that answers the
[verify challenge](#the-verify-challenge), and an example receiver at `/rante/events`
([examples/events-receiver](../examples/events-receiver)):

| Language | Repository |
|---|---|
| Node.js | [rante-apps-sdk-node](https://github.com/rante-corporation/rante-apps-sdk-node) |
| Python | [rante-apps-sdk-python](https://github.com/rante-corporation/rante-apps-sdk-python) |
| .NET | [rante-apps-sdk-dotnet](https://github.com/rante-corporation/rante-apps-sdk-dotnet) |
| Java | [rante-apps-sdk-java](https://github.com/rante-corporation/rante-apps-sdk-java) |
| Go | [rante-apps-sdk-go](https://github.com/rante-corporation/rante-apps-sdk-go) |
| PHP | [rante-apps-sdk-php](https://github.com/rante-corporation/rante-apps-sdk-php) |

All six pass the same cases, [conformance/events.json](../conformance/events.json). If you write your own verifier,
run it against that file too.

The verifier's options (each SDK spells them the way its language does):

| Option | Default |
|---|---|
| `appId` | required: your app's Application (client) ID |
| `jwksUrl` | `https://api.rante.com/api/v1/app-events/keys` |
| `issuer` | `https://api.rante.com/app-events` |
| `maxAgeSeconds` | `300` |
| `clockSkewSeconds` | `60` |

Tests can also give it their own clock and key source. `verify(token)` returns the event, or fails with one of the
codes under [Answers](#answers):

| Field | Value |
|---|---|
| `id` | `jti` |
| `type` | the event's name, such as `app.installed` (the member name in `events` without `urn:rante:app-events:`) |
| `tenantId` | `tid` |
| `sequence` | `seq` |
| `issuedAt` | `iat` |
| `occurredAt` | `toe` |
| `data` | the event's data |

## Registering an endpoint

In the Rante Portal, open **Developers > Marketplace**, your listing, then its **Events** tab. Administrators of your
publisher tenant can change the endpoint; everyone in that tenant can see it. A listing has one endpoint. It is not in
`manifest.json`, so you can move it at any time, with no new version and no review.

### The URL

- `https://` only, on port 443;
- a DNS host name, never an IP address;
- not `rante.com` or one of its subdomains;
- no user name or password, and no `#fragment`;
- at most 2,048 characters.

A query string is allowed, but keep secrets out of it: the URL is shown in the Portal and kept in the delivery log,
and the signature already proves that a request comes from Rante.

The host name must resolve to a public address. Rante checks the address on every attempt and refuses private,
loopback, link-local and other addresses that are not public (the attempt fails with `address_refused`).

### The verify challenge

Saving a URL sends it an `app.events.verify` event at once. Its data is a `challenge` of 43 base64url characters
(32 random bytes). Verify the token like any other, then answer within 10 seconds with any `2xx` status and the same
value in a JSON body:

```
HTTP/1.1 200 OK
Content-Type: application/json

{"challenge": "q3mJ9xV2bN8kL5pR7tW0yZ4cF6hD1sG3aE5uI8oK2nM"}
```

The SDK helpers do this for you.

- Only a URL that answers the challenge becomes Active. Until then it is kept as the pending URL, and the Portal shows
  what went wrong: the HTTP status, an error code and the time taken.
- When you change an Active URL, the old one keeps receiving events until the new one passes.
- **Verify again** sends a new challenge to the pending URL, or to the Active one when there is no pending URL.

### Choosing event types

The tab has a checkbox for each of the 15 lifecycle types ([Event types](#event-types), 1 to 15), all ticked by
default. Events of a type you did not tick are Skipped: never sent. `app.events.verify` and `app.events.test` have no
checkbox.

### States

| State | Meaning |
|---|---|
| Pending | saved, not verified yet; nothing is sent to it but the challenge |
| Active | verified; events are sent |
| Failing | every attempt since a given time has failed; events are still sent and retried, and one success makes the endpoint Active again |
| Off | you turned it off, it answered `410`, or every attempt failed for 5 days |

Events that happen while there is no Active or Failing endpoint (before the first verification, or while the endpoint
is Off) are Skipped, and when the endpoint goes Off, the events still waiting are Skipped too. Turning it on again does
not send them. **Turn on** needs a verified URL. After a time Off, compare your records with the listing's
**Customers > Installations** to catch up. The Portal shows a banner while the endpoint is Failing or Off.

The tab also shows the issuer, the JWKS URL and the algorithm ([Keys and rotation](#keys-and-rotation)).

### Send test event

**Send test event** sends `app.events.test` at once and shows the answer's HTTP status, the time taken and the start of
the answer. Each listing can send 10 test events and 5 verifications an hour.

### The delivery log

The Events tab lists the events of the last 30 days: time, type, tenant ID, status, attempts and the next attempt,
with filters for status, type and tenant. Open an event to see its decoded payload and every attempt: the time, the
HTTP status, an error code, the time taken and the first 256 characters of your answer.

| Status | Meaning |
|---|---|
| Pending | waiting for its first or next attempt |
| Delivered | your endpoint answered `2xx` |
| Failed | all 15 attempts failed, or your endpoint answered `410` |
| Skipped | not sent: there was no Active or Failing endpoint, you did not tick its type, or the endpoint was Off |

An attempt's error code is one such as `timeout`, `dns`, `connect`, `tls`, `address_refused` (the host name resolved
to an address that is not public), `http_status` (an answer other than `2xx`) or `rejected:<err>` (your endpoint
answered `400` with that `err`, for example `rejected:invalid_audience`).

**Resend** sends a Failed or Delivered event again, while the endpoint is Active or Failing. Its attempts start over
and its `jti` stays the same.

## The request

```
POST /rante/events HTTP/1.1
Host: app.example.com
Content-Type: application/secevent+jwt
Accept: application/json
User-Agent: Rante-App-Events/1.0 (+https://developer.rante.com/apps)
Rante-Event-Id: 6f1c2b8e-3d4a-4c5b-9e6f-7a8b9c0d1e2f
Rante-Event-Type: app.uninstalled
Rante-Delivery-Attempt: 1

eyJhbGciOiJFUzI1NiIsInR5cCI6InNlY2V2ZW50K2p3dCIsImtpZCI6Ii4uLiJ9.eyJpc3MiOiJodHRwczovL2FwaS5yYW50ZS5jb20vYXBwLWV2ZW50cyIs...
```

| Header | Value |
|---|---|
| `Content-Type` | `application/secevent+jwt` |
| `Accept` | `application/json` |
| `User-Agent` | `Rante-App-Events/1.0 (+https://developer.rante.com/apps)` |
| `Rante-Event-Id` | the event's `jti` |
| `Rante-Event-Type` | the event's name, such as `app.uninstalled` |
| `Rante-Delivery-Attempt` | `1` for the first attempt, then `2`, `3` and so on; `1` again after a Resend |

The three `Rante-` headers are hints for logs and routing. They are not signed: never trust them, and take the event's
ID and type from the verified token.

The body is the token in compact form (three base64url parts joined by dots) and nothing else: no JSON around it, no
form encoding. Rante's tokens are at most 16 KiB. There is no `Authorization` header and no shared secret: the
signature is the proof.

Rante does not follow redirects. A `3xx` answer is a failed attempt.

## The token

### Header

```json
{ "alg": "ES256", "typ": "secevent+jwt", "kid": "<the key's RFC 7638 thumbprint, base64url>" }
```

Exactly these three members. `kid` names a key in Rante's [JWKS](#keys-and-rotation).

### Claims

| Claim | Value |
|---|---|
| `iss` | `https://api.rante.com/app-events`, exactly |
| `aud` | your app's Application (client) ID, a GUID in lower case |
| `iat` | when this attempt was signed, in seconds since 1970. Every attempt is signed again, so `iat` is always recent |
| `jti` | the event's ID, a GUID. It is the same on every attempt and after a Resend |
| `toe` | when the change happened, in seconds since 1970 |
| `tid` | the customer's tenant ID, a GUID. For `app.events.verify` and `app.events.test`, your own publisher tenant's ID |
| `seq` | the event's sequence number, a whole number. A larger `seq` was queued later; the numbers are not consecutive. `0` for `app.events.verify` and `app.events.test` |
| `events` | an object with exactly one member: `"urn:rante:app-events:<name>": { data }` |

There is no `exp` and no `sub`. A receiver limits a token's age with `iat` instead.

### Example

The header and payload of an `app.uninstalled` event, decoded (the `kid` is an example):

```json
{
  "alg": "ES256",
  "typ": "secevent+jwt",
  "kid": "Hq2Sv0lB7f3kTzN9cWm4YrX1pD8uJ6eA5gK0oL2iQvE"
}
```

```json
{
  "iss": "https://api.rante.com/app-events",
  "aud": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
  "iat": 1798637660,
  "jti": "6f1c2b8e-3d4a-4c5b-9e6f-7a8b9c0d1e2f",
  "toe": 1798637655,
  "tid": "7c6f2a10-5b3e-4d8a-9f21-0e4d6b8c1a2f",
  "seq": 48213,
  "events": {
    "urn:rante:app-events:app.uninstalled": {
      "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
      "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
      "appData": { "purgeAfter": "2027-01-29T13:34:15Z" }
    }
  }
}
```

[schema/events.schema.json](../schema/events.schema.json) describes the payload and the data of every type.

## Verifying an event

Make these checks in this order. The first one that fails decides the `err` of your [answer](#answers).

1. **Size and form.** The body is at most 64 KiB (65,536 characters) and a JWS in compact form: three base64url parts
   joined by dots, whose header and payload decode to JSON objects. The JSON serialization of a JWS is not accepted.
   Otherwise `invalid_request`.
2. **Header.**
   - `alg` is exactly `ES256`. Case matters: `es256` is refused, and so are `RS256`, `HS256` and `none`.
   - `typ` is `secevent+jwt`, compared without regard to case, with or without an `application/` prefix
     ([RFC 8725](https://www.rfc-editor.org/rfc/rfc8725)). A header without `typ` is refused.
   - The header has none of `jku`, `x5u`, `jwk`, `x5c`, `crit` or `zip`.

   Otherwise `invalid_request`.
3. **Key.** Take the key with the header's `kid` from Rante's JWKS, `https://api.rante.com/api/v1/app-events/keys`.
   Keep the JWKS for 10 minutes. When the `kid` is not in it, fetch it again, but at most once every 30 seconds. A
   header without `kid`, or a `kid` that is still not there, is `invalid_key`.
4. **Signature.** ECDSA with P-256 and SHA-256 over the ASCII bytes of `<header>.<payload>` as they were sent. The
   signature part decodes to 64 bytes: `r` then `s`, 32 bytes each, big-endian (not DER). Otherwise
   `authentication_failed`.
5. **`iss`** is exactly `https://api.rante.com/app-events`: case matters, and there is no slash at the end. A missing
   or different `iss` is `invalid_issuer`.
6. **`aud`** is your app's client ID, or an array that contains it. The GUIDs are compared without regard to case. A
   missing or different `aud` is `invalid_audience`.
7. **The other claims.** Each of these that fails is `invalid_request`:
   - `iat` is a number, no more than 300 seconds old and no more than 60 seconds ahead of your clock (both can be
     changed in the verifier's options);
   - `jti` is a string that is not empty;
   - `toe` is a number;
   - `tid` is a GUID;
   - `seq` is a whole number, 0 or more;
   - `events` is an object with exactly one member, whose name starts with `urn:rante:app-events:` and whose value is
     an object.

The event's type is that member's name without `urn:rante:app-events:`, and its data is the member's value.

- **Never fetch keys from a URL in the token, and never use a key it carries.** Use only the JWKS URL above (or the
  one in your verifier's options). That is why a token with `jku`, `x5u`, `jwk` or `x5c` is refused rather than
  ignored.
- **Never accept an event signed by the login keys.** The keys of login.rante.com sign access tokens. The event
  verifier never reads them, and an app token verifier refuses a token whose `typ` is `secevent+jwt`
  ([tokens.md](tokens.md#checks)).
- **Do not check `toe` against your clock.** A Resend can come days after the change; only `iat` is recent.
- **Accept types you do not know.** Answer `2xx` and ignore them: Rante may add types.
- **With a JWT library,** allow `ES256` only, and turn off any rule that requires `exp`: Rante's tokens have none.
  Some crypto libraries want ECDSA signatures in DER; convert the 64 raw bytes first.

The server SDKs do all of this.

## Answers

| Your answer | What Rante does |
|---|---|
| any `2xx` (`202 Accepted` is recommended) | the event is Delivered |
| `400` with `{"err": "<code>", "description": "<text>"}` | logs `rejected:<code>`, then retries |
| `410 Gone` | the event is Failed and the endpoint goes Off |
| `429` or `503` with `Retry-After` | retries after the time it asks for, up to 6 hours |
| anything else (`3xx`, other `4xx` and `5xx`), or no answer | retries |

Refuse an event with `400` and one of the [RFC 8935](https://www.rfc-editor.org/rfc/rfc8935) codes:

| `err` | Meaning |
|---|---|
| `invalid_request` | the token is malformed or too large, its header is not allowed, or a claim other than `iss` and `aud` is missing or wrong |
| `invalid_key` | no key in Rante's JWKS has the token's `kid` |
| `authentication_failed` | the signature does not match |
| `invalid_issuer` | `iss` is not Rante's event issuer |
| `invalid_audience` | `aud` is not your app |

Rante retries a refused event anyway, because the cause is often a clock or a key cache. `description` is for people:
keep it short, and never put secrets in it, because the start of every answer is kept in the delivery log.

Answer `410` only when the URL will never take events again: the endpoint stays Off until someone turns it on in the
Portal.

## Delivery

**At least once.** The same event can arrive more than once: after a lost answer, a timeout, or a Resend. Keep the
`jti` of every event you have handled for at least 7 days, and answer `2xx` without acting again when one comes back.
Record a `jti` only once the event is handled or safely queued, so that a retry after a crash is not dropped.

**Order.** Rante sends the events of one installation one at a time, oldest first. An event that fails waits for its
retry and does not hold back the ones after it, so a newer event can arrive before an older one. Compare `seq`: for
each installation and each piece of state (such as `assignmentRequired` or the approved sets), keep the `seq` of the
event you last applied, and ignore an older one that arrives after it. Every event carries the whole state it is about
for that reason: `app.approval.extended`, for example, carries everything approved, not only what was added.

**Retries.** After a failed attempt Rante waits 1, 2, 4, 8, 16, 32, 64, 128 and 256 minutes (after attempts 1 to 9),
then 6 hours after each later attempt. Each wait is made up to 20% longer or shorter at random. There are 15 attempts
in all: without `Retry-After`, the last comes about 38 hours after the first. When the 15th fails too, the event is
Failed; it stays in the delivery log for 30 days, where **Resend** sends it again.

**Endpoint health.** If every attempt fails for 5 days, Rante turns the endpoint Off and new events are Skipped. One
success before that makes it Active again.

**Limits.**

- Rante waits 5 seconds to connect and 10 seconds in all for your answer. Answer first, and queue slow work.
- It reads the first 4 KiB of your answer and drops the rest. The first 256 characters, without control characters,
  go into the delivery log.
- At most 4 events are on their way to one endpoint at a time.

## Event types

| # | Type | Sent when |
|---|---|---|
| 1 | `app.installed` | a tenant's admin installed the app |
| 2 | `app.consent.updated` | an admin consented to a new revision of your app registration's permissions |
| 3 | `app.approval.granted` | an admin approved what the app runs with, for the first time |
| 4 | `app.approval.extended` | an admin approved what a newer version adds |
| 5 | `app.turned_off` | an admin turned the app off for the tenant |
| 6 | `app.turned_on` | an admin turned it on again |
| 7 | `app.access.added` | a person, group or org unit was chosen to use the app |
| 8 | `app.access.removed` | a person, group or org unit was taken off that list |
| 9 | `app.access.policy_changed` | an admin turned "only chosen people can use it" on or off |
| 10 | `tenant.user.removed` | a person who could use the app left the tenant |
| 11 | `app.uninstalled` | an admin removed the app |
| 12 | `app.data.closed` | the app's data at Rante was closed |
| 13 | `app.data.reopened` | the app was installed again in time, and its data at Rante is back |
| 14 | `app.data.purge_scheduled` | an admin chose to delete the app's data at Rante now |
| 15 | `app.data.purged` | the last of the app's data at Rante was deleted |
| 16 | `app.events.verify` | you saved an endpoint URL or chose **Verify again** |
| 17 | `app.events.test` | you chose **Send test event** |

The data of every event, except `app.events.verify` and `app.events.test`, has:

| Member | Value |
|---|---|
| `installationId` | the ID of this installation of your app (one per tenant that installed it) |
| `appId` | your app's Application (client) ID |

IDs are GUIDs in lower case. Times in `data` are RFC 3339 in UTC, ending in `Z`, such as `2027-01-29T13:34:15Z`, and
may carry fractions of a second. Counts are whole numbers.

**What events never carry.** Only IDs, codes, counts and times are sent, plus, in the approval events, the permissions
and origins of your own manifest. Never names, email addresses, app data values, tokens, or a tenant's URLs. Rante
may add members to `data`: ignore the ones you do not know.

### `app.installed`

A tenant's admin installed the app and consented to your app registration's permissions.

| Member | Value |
|---|---|
| `consent` | `{ permissions, revision }`: the registration's permissions the admin consented to, each `{ kind, value }` with `kind` `Delegated` or `Application`, ordered by kind and value, and the revision of the registration's permission list they consented to (a whole number) |
| `assignmentRequired` | `true` when only the people, groups and org units the admin chooses can use the app; `false` when everyone in the tenant can |
| `appData` | `"new"`, or `"restored"` when the tenant installed the app again before its earlier data at Rante was deleted, and that data is back |

```json
{
  "urn:rante:app-events:app.installed": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "consent": { "permissions": [{ "kind": "Delegated", "value": "users.read" }], "revision": 3 },
    "assignmentRequired": false,
    "appData": "new"
  }
}
```

### `app.consent.updated`

An admin consented again, to a newer revision of your app registration's permissions.

| Member | Value |
|---|---|
| `consent` | `{ permissions, revision, previousRevision }`: the permissions consented to now, the new revision and the one consented to before |

```json
{
  "urn:rante:app-events:app.consent.updated": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "consent": {
      "permissions": [{ "kind": "Application", "value": "groups.read" }, { "kind": "Delegated", "value": "users.read" }],
      "revision": 4,
      "previousRevision": 3
    }
  }
}
```

### `app.approval.granted`

A tenant's admin approved, for the first time, what the app runs with in Rante: its manifest's permissions, its
`connect` origins, how it is hosted and, for an external app, the origin of its entry point (see
[manifest.md](manifest.md#permissions)).

| Member | Value |
|---|---|
| `approved` | `{ permissions, connect, hostingKinds, entryOrigins }`: everything the tenant has approved after this change. Each is a list of strings in ordinal order: manifest permissions, `connect` origins, hosting kinds (`Bundle`, `External`) and the origins of external entry points |

The event does not name a version: the tenant runs the newest version within what it has approved.

```json
{
  "urn:rante:app-events:app.approval.granted": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "approved": {
      "permissions": ["appdata.tenant", "auth.token", "user.read"],
      "connect": ["https://api.contoso.example"],
      "hostingKinds": ["Bundle"],
      "entryOrigins": []
    }
  }
}
```

### `app.approval.extended`

An admin approved what a newer version adds, such as a permission or a `connect` origin.

| Member | Value |
|---|---|
| `approved` | as in `app.approval.granted`: everything approved after this change |
| `added` | what this approval added, as lists with the same names |

```json
{
  "urn:rante:app-events:app.approval.extended": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "approved": {
      "permissions": ["appdata.tenant", "auth.token", "notifications", "user.read"],
      "connect": ["https://api.contoso.example", "https://files.contoso.example"],
      "hostingKinds": ["Bundle"],
      "entryOrigins": []
    },
    "added": {
      "permissions": ["notifications"],
      "connect": ["https://files.contoso.example"],
      "hostingKinds": [],
      "entryOrigins": []
    }
  }
}
```

### `app.turned_off`

A tenant's admin turned the app off. Nobody in the tenant can use it until it is turned on again; the installation and
its data stay. No data beyond the common members.

```json
{
  "urn:rante:app-events:app.turned_off": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c"
  }
}
```

### `app.turned_on`

The app was turned on again. No data beyond the common members.

```json
{
  "urn:rante:app-events:app.turned_on": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c"
  }
}
```

### `app.access.added`

A person, group or org unit was added to the ones who can use the app.

| Member | Value |
|---|---|
| `principal` | `{ type, id }`: `type` is `user`, `group` or `unit` (an org unit), and `id` its Rante object ID. For a `user`, that is the `oid` claim in their access tokens. Ignore a `type` you do not know |
| `reason` | `"assigned"`. Rante may add other reasons |

Rante does not expand groups and org units: you learn the group's ID only, and people who join or leave it later send
no event.

```json
{
  "urn:rante:app-events:app.access.added": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "principal": { "type": "group", "id": "2d4e6f80-1a3c-4b5d-8e7f-90a1b2c3d4e5" },
    "reason": "assigned"
  }
}
```

### `app.access.removed`

A person, group or org unit was taken off the ones who can use the app.

| Member | Value |
|---|---|
| `principal` | as in `app.access.added` |
| `reason` | `"unassigned"`. Rante may add other reasons |

```json
{
  "urn:rante:app-events:app.access.removed": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "principal": { "type": "user", "id": "5e8d7c6b-4a39-4281-9f0e-1d2c3b4a5f60" },
    "reason": "unassigned"
  }
}
```

### `app.access.policy_changed`

An admin changed whether the app is open to everyone in the tenant.

| Member | Value |
|---|---|
| `assignmentRequired` | `true`: only the chosen people, groups and org units can use the app. `false`: everyone in the tenant can |

```json
{
  "urn:rante:app-events:app.access.policy_changed": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "assignmentRequired": true
  }
}
```

### `tenant.user.removed`

A person left the tenant: an admin removed them, directory sync removed them, or a guest was removed or left. One
event goes to each installation in that tenant the person could use, turned off ones included:

- the ones open to everyone;
- the ones where the person was chosen by name;
- the ones limited to groups or org units. Once the person is gone Rante cannot tell which groups they were in, so
  every installation that chooses a group or an org unit is told, whether or not the person was in one.

Guests are included. No event is sent when a person is only turned off and is still a member.

| Member | Value |
|---|---|
| `userId` | the person's Rante object ID: the `oid` claim in their access tokens for your app |
| `guest` | `true` for a guest (someone from another company, signed in to the tenant) |

Delete what you keep for this person in this tenant. Rante deletes their `user`-scope app storage (`Rante.data`) in
the tenant as well.

```json
{
  "urn:rante:app-events:tenant.user.removed": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "userId": "5e8d7c6b-4a39-4281-9f0e-1d2c3b4a5f60",
    "guest": false
  }
}
```

### `app.uninstalled`

A tenant's admin removed the app.

| Member | Value |
|---|---|
| `appData` | `{ purgeAfter }`: Rante keeps the app's data at Rante until this time and deletes it then, unless the tenant installs the app again before. `null` when Rante holds no app data for the installation |

```json
{
  "urn:rante:app-events:app.uninstalled": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "appData": { "purgeAfter": "2027-01-29T13:34:15Z" }
  }
}
```

### `app.data.closed`

The app's storage at Rante for this installation (`Rante.data`, both scopes) was closed: when the app was removed, or
later by Rante's cleanup. Nobody can read or change it now.

| Member | Value |
|---|---|
| `purgeAfter` | when Rante deletes it, unless the tenant installs the app again before |
| `bytes` | the size of the data, in bytes |
| `keys` | the number of keys |

```json
{
  "urn:rante:app-events:app.data.closed": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "purgeAfter": "2027-01-29T13:34:15Z",
    "bytes": 183402,
    "keys": 57
  }
}
```

### `app.data.reopened`

The tenant installed the app again before `purgeAfter`, and its storage at Rante is back as it was.

| Member | Value |
|---|---|
| `bytes` | the size of the data, in bytes |
| `keys` | the number of keys |

```json
{
  "urn:rante:app-events:app.data.reopened": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "bytes": 183402,
    "keys": 57
  }
}
```

### `app.data.purge_scheduled`

After removing the app, a tenant's admin chose to delete its data at Rante now instead of waiting.

| Member | Value |
|---|---|
| `purgeAfter` | the new time from which Rante deletes the data; it replaces the one in `app.data.closed` |

```json
{
  "urn:rante:app-events:app.data.purge_scheduled": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "purgeAfter": "2026-12-30T14:02:41Z"
  }
}
```

### `app.data.purged`

The last of the app's data at Rante for this installation was deleted. If your terms say so, delete your own copy
too.

| Member | Value |
|---|---|
| `purgedAt` | when the last of it was deleted |
| `rows` | the number of stored items deleted, over every pass |
| `bytes` | their size, in bytes |

```json
{
  "urn:rante:app-events:app.data.purged": {
    "installationId": "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "appId": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
    "purgedAt": "2026-12-30T14:17:09Z",
    "rows": 57,
    "bytes": 183402
  }
}
```

### `app.events.verify`

You saved an endpoint URL or chose **Verify again**. Answer as [The verify challenge](#the-verify-challenge) says.
There is no `installationId` or `appId`; `tid` is your own publisher tenant's ID and `seq` is `0`.

| Member | Value |
|---|---|
| `challenge` | 43 base64url characters (32 random bytes) |

```json
{
  "urn:rante:app-events:app.events.verify": {
    "challenge": "q3mJ9xV2bN8kL5pR7tW0yZ4cF6hD1sG3aE5uI8oK2nM"
  }
}
```

### `app.events.test`

You chose **Send test event**. Answer `2xx`. There is no `installationId` or `appId`; `tid` is your own publisher
tenant's ID and `seq` is `0`.

| Member | Value |
|---|---|
| `message` | `"This is a test event from Rante."` |

```json
{
  "urn:rante:app-events:app.events.test": {
    "message": "This is a test event from Rante."
  }
}
```

## Keys and rotation

| | |
|---|---|
| Issuer | `https://api.rante.com/app-events` (a name only: nothing is fetched from it) |
| JWKS | `https://api.rante.com/api/v1/app-events/keys` |
| Algorithm | `ES256` (ECDSA with P-256 and SHA-256) |

The JWKS lists the current key, the next one and the previous one:

```json
{
  "keys": [
    { "kty": "EC", "crv": "P-256", "x": "...", "y": "...", "kid": "...", "alg": "ES256", "use": "sig" }
  ]
}
```

- Each `kid` is the key's [RFC 7638](https://www.rfc-editor.org/rfc/rfc7638) thumbprint, in base64url.
- The next key is in the JWKS at least 7 days before Rante starts signing with it, and the previous key stays there
  for a day after.
- Every attempt is signed again when it is sent, so a retry or a Resend never needs an old key.
- A verifier that keeps the JWKS for 10 minutes and fetches it again for an unknown `kid` follows a rotation with no
  restart.

These keys are used for nothing else. The event key has its own issuer, its own JWKS and its own `typ`; the JWKS of
login.rante.com never contains it, so no app token verifier can take an event for an access token.

## Security notes

**What the signature gives you.** Only Rante can make an event that passes the checks above: the private key never
leaves Rante's key store, and there is no secret shared with publishers that could leak. Someone who finds your
endpoint can send it requests, but cannot:

- make an event, or change one: the signature covers every claim and the data;
- send you another app's events: `aud` is your app's client ID;
- replay an old event: `iat` must be recent. Within those few minutes your `jti` store stops a second copy;
- pass an access token off as an event, or an event as an access token: the keys, issuers and `typ` differ, and the
  SDKs check `typ` both ways.

**What it does not give you.**

- **Secrecy.** The token is signed, not encrypted. HTTPS keeps tenant and person IDs off the network and tells Rante
  it is talking to your server; the signature tells you the event is Rante's. You need both, which is why Rante sends
  only to `https` on port 443.
- **Authority.** An event is a hint to provision or clean up. Tokens and Rante's own checks decide access.
- **Completeness.** Types you did not tick, and events while the endpoint was Off, never arrive. Customers >
  Installations in the Portal is the list to reconcile with.

**Your endpoint.** Anyone can send it requests. Cap the body at 64 KiB, verify before doing any work, and refuse
with `400` quickly.

**Rante's sender.** Rante resolves your host name itself on every attempt, refuses addresses that are not public,
connects to the address it checked, follows no redirects, uses no proxy, and never sends to `rante.com`.

**Other people's servers.** Rante sends nothing to a URL until it answers the challenge. Each listing can ask for 5
verifications and 10 test events an hour, at most 4 events are on their way to an endpoint at a time, and an endpoint
that fails for 5 days is turned Off.

**Your publisher accounts.** Someone who takes over an administrator account of your publisher tenant can point your
events at their own server and learn installation facts for your app: tenant IDs and person IDs. Every change to the
endpoint is recorded with who made it. Protect those accounts as you protect your app registration.

**Privacy.** Events carry IDs, not names. A removed person's ID goes only to the apps they could use. The tenant's
admins are told, where they install and approve your app and on its page, what your server is told. When a tenant
removes your app and its data is purged, delete your copy as your terms say; Rante cannot do that for you.

**Rante's logs.** The delivery log never stores the token or the request headers. It keeps the first 256 characters
of your answer, with control characters removed.
