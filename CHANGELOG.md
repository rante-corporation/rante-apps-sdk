# Changelog

## Lifecycle events (unreleased)

Rante can send an app's own server signed lifecycle events: installed, consent updated, approval granted or extended,
turned off or on, access added or removed, access policy changed, a person removed from the tenant, uninstalled, and
the app's data at Rante closed, reopened, scheduled for deletion or deleted. Each is a Security Event Token (RFC 8417,
ES256, `typ` `secevent+jwt`) pushed as RFC 8935 describes, to an endpoint the publisher registers on the listing's
Events tab in the Rante Portal. See [docs/events.md](docs/events.md). The server SDKs verify them; `@rante/sdk` and
`@rante/cli` do not change.

### Docs, schema and conformance

- `docs/events.md`: registering and verifying an endpoint, the request, the token and every claim, the checks in
  order with their RFC 8935 error codes, answers, delivery (at least once, ordering and `seq`, retries, Resend), all
  17 event types with their data, keys and rotation, and security notes.
- `schema/events.schema.json`: a JSON Schema for the decoded token, with the data of each event type.
- `conformance/events.json`: the verification cases every server SDK passes. Its test harness generates the keys
  and serves them as a local JWKS.
- `conformance/tokens.json`: two cases. An app token verifier refuses a token whose `typ` is `secevent+jwt`, with or
  without `application/`, in any case; `docs/tokens.md` says so.
- `docs/security.md`: a lifecycle events section.

### Examples

- `examples/events-receiver`: a walkthrough of a receiver (verify, the challenge, `202`, repeats, `400` with `err`)
  that links to each server SDK's example at `/rante/events`.

## @rante/sdk 0.4.0 (unreleased)

Error reports: an app tells Rante about its errors, and its publisher sees how often each one happens (counts only,
never who). A report carries the error's name, the app's own code and up to 5 file:line frames of the app's own
files, never the message. See [docs/protocol.md](docs/protocol.md#error-reports) and
[docs/security.md](docs/security.md#error-reports).

- `Rante.reportError(error, { code?, handled? })` over the new `errors.report` method (no permission). It takes the
  longest valid start of `error.name` (`Error` when there is none), sends `code` only when it is 1 to 64 of
  `a-z 0-9 _ . -`, and reads the frames of `error.stack` as Chrome, Edge, Firefox and Safari write it: only files on
  the page's own origin, without the `/{version}/` folder, the query or the hash. It sends nothing to a host that does
  not list `errors.report` in `capabilities`, sends at most 20 reports a minute, and never rejects.
- `Rante.init()` reports uncaught errors (`error`) and unhandled promise rejections (`unhandledrejection`) with
  `handled: false`. `init({ reportErrors: false })` turns that off.
- `@rante/sdk/host`: the bridge always advertises `errors.report`, refuses a report with any field or shape other than
  `name`, `code`, `handled` and `frames` (`invalid_request`), passes it to an `errors.report` handler when it has
  one, and answers `{ ok: true }`.
- TypeScript definitions for both.

## @rante/sdk 0.3.0 and @rante/cli 0.2.0 (unreleased)

Data permissions: an app can read the tenant's data through Rante Graph and keep its own data at Rante, as the person
using it, with permissions the tenant's admin approves. See [docs/protocol.md](docs/protocol.md#rante-graph) and
[docs/manifest.md](docs/manifest.md#data-permissions).

### @rante/sdk

- `Rante.graph.get`, `post`, `patch`, `put`, `delete`, `download` and `upload` over the new `graph.request` method. A
  path is relative to the person's tenant (`/me`, `/users`, `/groups`, `/departments`, `/legalEntities`, `/drive`,
  `/storage-accounts`); Rante Graph's answer comes back as `{ status, ok, body, file }` whatever its status.
- `Rante.data.get`, `getMany`, `set`, `delete`, `list` and `usage` over the new `appdata.*` methods, in the `user` or
  the `tenant` scope, with etags (`ifMatch`, `ifNoneMatch: '*'`). Bundle apps have no browser storage; this replaces it.
- Nine permissions: `graph:me.read`, `graph:users.read`, `graph:groups.read`, `graph:departments.read`,
  `graph:legalentities.read`, `graph:drive.read`, `graph:drive.write`, `appdata.user` and `appdata.tenant`.
- Two error codes, `conflict` and `quota_exceeded`. A code the SDK does not know now reaches the app as `host_error`.
- `request()` takes `transfer`, to move an `ArrayBuffer` to the host instead of copying it.
- `@rante/sdk/host`: the bridge checks `graph.request` (method, path, route and permission, body and file rules) and
  `appdata.*` (scope, permission, keys, values and preconditions) before a handler runs. Without a `graph.request`
  handler it answers `not_supported`, because it has no Rante backend. `createMemoryAppData()` gives `appdata.*`
  handlers that keep data in memory with the limits of Rante's own store, for developing an app outside Rante.
  `GRAPH_ROUTES` and `APPDATA_LIMITS` are exported.
- TypeScript definitions for all of it.

### @rante/cli

- `rante validate` and `pack` accept the nine data permissions. Any other `graph:` permission is refused with
  `permission_not_available` ("... is not available to hosted apps yet.").
- `connect` refuses `rante.com` and its subdomains with `connect_host_not_allowed`: an app calls Rante through the host
  bridge. The JSON Schema says the same.

### Examples

- `examples/notes-bundle`: a small notes app that keeps each person's notes with `Rante.data` and greets them with
  `Rante.graph.get('/me')`.

## @rante/sdk 0.2.0 (unreleased)

The Bundle profile of protocol version 1. A bundle app's document runs in an opaque origin (the gallery's
`Content-Security-Policy` sandbox has no `allow-same-origin`), so its messages arrive with the origin `"null"` and only
the target `"*"` reaches it. A frame token in the page's address takes the place of the origin checks; see
[docs/protocol.md](docs/protocol.md#bundle-apps). External apps are unchanged.

- `rante-sdk.js` reads `rante_frame` from `location.search` when it loads and sends it as `frame` in its hello. The
  hello still goes only to the host origins, never to `"*"`, and the check of `connect` is unchanged.
- `@rante/sdk/host`: `createBundleBridge` accepts a hello only from its iframe, with the origin `"null"` and the frame
  token of the address it loaded, and posts `connect` to that iframe with `"*"`. `bundleFrameTarget` checks a bundle
  address before it is framed: the gallery origin computed from the AppId, a path under `/{version}/`, and a query of
  exactly `rante_frame=<token>`. `galleryOrigin` computes that origin.
- `frameAttributes({ hosting: 'bundle' })` now gives the gallery's own sandbox flags
  (`allow-scripts allow-forms allow-popups allow-modals allow-downloads`: `allow-modals` added,
  `allow-popups-to-escape-sandbox` removed) and `referrerpolicy="no-referrer"`. External frames are unchanged.
- docs: the Bundle profile in protocol.md and security.md; README: keep `?rante_frame=` on links between a bundle's
  own pages, and the token expires after at most 600 seconds.
- docs/security.md: the headers the gallery sends, as it sends them. Pages are `no-store`; other files are
  `public, max-age=300` with `Access-Control-Allow-Origin: *` and an `ETag` (no longer "immutable, one year"). Errors
  are `no-store`. A file requested with a query string is not found.

## 0.1.0 (unreleased)

First version of both packages. Rante's hosting of apps (the Developers portal upload, gallerycdn.rante.com and the
My apps frame) is being built to this design; until it is live, the SDK has no host to connect to.

### @rante/sdk

- `Rante.init()` handshake with the Rante host over `postMessage` and a private `MessageChannel`; the hello goes only
  to `https://portal.rante.com`, never to `"*"`.
- `getContext()`, `getUser()`, `getTenant()`, `getAccessToken()` (cached), `notify()`, `openUrl()`, `resize()`
  (and `autoResize`), `setTitle()`, `ready()`, `on()` / `off()` for `theme.changed` and `context.changed`, and
  `request()` for raw protocol calls.
- Permission scopes: `user.read`, `user.email`, `tenant.read`, `auth.token`, `notifications`, `navigation`,
  `clipboard.write`.
- `@rante/sdk/host`: the reference host bridge, which checks every request against the tenant's grants, filters the
  context, rate-limits, and builds the frame's `sandbox` and `allow` attributes.
- TypeScript definitions for both.

### @rante/cli

- `rante init`, `validate`, `pack`, `inspect` and `unpack`.
- The package checks Rante's servers run: ZIP signature and 50 MiB limit, manifest.json validated in memory (strict
  JSON, no duplicate fields), entry point and icon present, an allow-list of file types, executable signatures,
  zip-slip path rules, duplicates, links, overlapping entries, size and ratio limits, CRC-32.
- Manifest URLs (an external `entryPoint` or `icon`, `author.url`) need a public host name: no `localhost`, IP
  address, dot at the end or numeric last part. `author.email` refuses control and invisible formatting characters.
- Reproducible packages: the same folder gives the same bytes.
- `.ranteignore` support.
