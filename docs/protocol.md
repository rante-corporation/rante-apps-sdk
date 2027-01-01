# The Rante Apps protocol (version 1)

Rante opens every app, bundle or external, in a sandboxed `<iframe>` on the host page (My apps in the Rante Portal,
`https://portal.rante.com`). The app and the host talk only through `postMessage`: first a handshake on the window,
then requests and events on a private `MessageChannel`. `@rante/sdk` (`rante-sdk.js`) is the app side;
`rante-host.js` is the reference host side and what Rante's pages use.

You need this document only to implement the protocol yourself. With the SDK, call `Rante.init()` and the methods in
the [SDK README](../packages/sdk/README.md).

## Handshake

```
 app (iframe)                                        host page (portal.rante.com)
     |  hello {rante:1, type:"hello", sdk, nonce,          |
     |         appId?, frame?}                             |
     |  -> window.parent.postMessage(msg, hostOrigin)      |   every 250 ms until connected
     | --------------------------------------------------> |   checks: event.source is the app's iframe,
     |                                                     |   event.origin is the app's origin ("null" for
     |                                                     |   a bundle, with frame = its frame token),
     |                                                     |   appId matches
     |  connect {rante:1, type:"connect", nonce, protocol, |
     |           host, app, permissions, capabilities,     |
     |           locale, theme}  + MessagePort             |
     | <-------------------------------------------------- |   iframe.contentWindow.postMessage(msg, appOrigin, [port])
     |  checks: event.source === window.parent,            |   ("*" for a bundle)
     |  event.origin is an allowed host origin,            |
     |  nonce matches its hello                            |
     |                                                     |
     |  requests and events on the MessagePort only        |
```

1. **hello.** The app posts `{ rante: 1, type: "hello", sdk: "<version>", nonce: "<random hex>", appId?: "<client id>",
   frame?: "<frame token>" }` to `window.parent`, once for each allowed host origin (by default only
   `https://portal.rante.com`). It never posts to `"*"`: a page that frames the app without being Rante receives
   nothing. It repeats every 250 ms, because the host may attach its listener after the app starts. `frame` is the
   value of the `rante_frame` query parameter of the page's own address, which only bundle apps have (see
   [Bundle apps](#bundle-apps)); the SDK reads it when `rante-sdk.js` runs, before app code can rewrite the address,
   and leaves the field out when there is none.
2. **connect.** For an external app, the host accepts a hello only when `event.source` is the iframe it created,
   `event.origin` is exactly the app's origin (the origin of `entryPoint`), and `appId`, when present, is the app it
   opened. It creates a `MessageChannel`, keeps `port1`, and posts `connect` with `port2` to that one origin. A bundle
   app's frame has no origin to check or post to; [Bundle apps](#bundle-apps) describes what the host checks instead.
   `connect` holds:

   | Field | Meaning |
   |---|---|
   | `nonce` | the hello's nonce, so the app knows the answer is for this page load |
   | `protocol` | `1` |
   | `host` | `{ name: "portal", version }` |
   | `app` | `{ id, version }`: the app and version the host opened |
   | `permissions` | the scopes the tenant granted (a subset of the manifest's `permissions`) |
   | `capabilities` | the methods this host answers |
   | `locale` | the person's language, such as `en-US` |
   | `theme` | `"light"` or `"dark"` |

3. The app accepts `connect` only from `window.parent`, from an allowed host origin, with its own nonce and a port.
   From then on both sides use the port. A new page load in the frame says hello again; the host then closes the old
   port and hands over a new one.

## Bundle apps

Rante serves a bundle app's files from `https://{app}.gallerycdn.rante.com`, where `{app}` is the app's AppId as 32
lower-case hex digits, and every response carries a `Content-Security-Policy` sandbox without `allow-same-origin`
(see [security.md](security.md)). The app's document therefore always has an **opaque origin**. Two rules of the
handshake above cannot hold for it: its messages reach the host with `event.origin` equal to the string `"null"`, and
a message posted with the target origin `https://{app}.gallerycdn.rante.com` never reaches it. Version 1 keeps
everything else and replaces those two rules with a **frame token**:

- **The address.** The host loads `https://{app}.gallerycdn.rante.com/{version}/{entryPoint}?rante_frame=<token>`.
  Rante issues the token for that one frame load; it expires after at most 600 seconds, and the gallery answers a
  page request (a navigation) only with a valid token. Before it frames anything the host checks the address: the
  origin is the one it computes from the AppId (never one taken from the address), the path starts with `/{version}/`
  (the version is 1 to 64 of `0-9 A-Z a-z . + -`, not `.` or `..`), and the query is exactly `rante_frame=<token>`.
- **hello.** The app sends the token as `frame`. The SDK does this for you: it reads `rante_frame` from
  `location.search` when `rante-sdk.js` runs. The hello still goes only to the host origins, never to `"*"`.
- **What the host accepts.**

  | Check | Bundle | External |
  |---|---|---|
  | `event.source` is the iframe's `contentWindow` | required | required |
  | `event.origin` | exactly `"null"` | exactly the app's origin |
  | `rante: 1`, `type: "hello"`, a `nonce` of 1 to 128 characters | required | required |
  | `appId`, when present | the app the host opened (case ignored) | same |
  | `frame` | required: the token in the address the host loaded | ignored |

- **connect** goes to the iframe's `contentWindow` with the target origin `"*"`, the only target an opaque origin
  receives. It is posted only to that window, and only right after a hello that passed the checks above.
- The app's own check of `connect` does not change: the host page has a real origin (`https://portal.rante.com`).

Why the token: `event.source` proves the hello came from the document in the host's own iframe, and `"null"` that the
document is sandboxed. But an app can follow a link that loads another site's page into its frame, and a page that
sandboxes itself is `"null"` too. Only the document the gallery served for this frame load knows the token: it is in
that document's own address, the gallery sends `Referrer-Policy: no-referrer`, and the host frames with
`referrerpolicy="no-referrer"`, so the address never leaks in a `Referer` header. Another page cannot connect, while
the bundle's own pages, opened with the same `?rante_frame=`, can.

**Moving between pages.** The token is needed on every page request, so a bundle app that links its own pages must
keep `?rante_frame=<the same token>` on those links; once the token has expired, such a link gets the gallery's 403
answer, and the person reloads the app from the host page (a reload gets a new token). Single-page apps with hash
routing (`/#/settings`) are not affected after they load. Files the page loads (scripts, styles, images, `fetch`)
need no token.

`rante-host.js` implements this profile as `createBundleBridge`, with `bundleFrameTarget` for the address checks and
`frameAttributes({ hosting: 'bundle' })` for the iframe.

## Requests and responses

On the port, the app sends `{ id, method, params }`; `id` is a number the app has not used on this port. The host
answers each request exactly once:

```json
{ "id": 7, "result": { } }
{ "id": 7, "error": { "code": "permission_denied", "message": "The app does not have the \"auth.token\" permission." } }
```

| Method | Permission | Params | Result |
|---|---|---|---|
| `context.get` | none (the result is filtered) | `{}` | `{ locale, theme, user?, tenant? }`. `user.id` and `user.displayName` with `user.read`; `user.email` with `user.email`; `tenant.id` and `tenant.name` with `tenant.read` |
| `auth.getToken` | `auth.token` | `{}` | `{ token, expiresOn }`: a JWT from login.rante.com for the signed-in person with `aud` = the app's client ID; `expiresOn` in milliseconds since 1970 |
| `notifications.show` | `notifications` | `{ message (1-500 chars), kind: "info"\|"success"\|"warning"\|"error" }` | `{}` |
| `navigation.open` | `navigation` | `{ url: "https://...", target: "blank"\|"self" }` | `{}`. `blank` opens a new tab after the host confirms it with the person; `self` opens a Rante page in place |
| `frame.ready` | none | `{}` | `{}`: the app has loaded; the host hides its loading indicator |
| `frame.resize` | none | `{ height: 0-100000 }` | `{}`: the frame's content height in CSS pixels |
| `frame.setTitle` | none | `{ title (0-100 chars) }` | `{}` |
| `graph.request` | the `graph:` permission of the path | `{ method, path, query?, body?, file? }` | `{ status, body?, file? }`: see [Rante Graph](#rante-graph) |
| `appdata.get` | `appdata.user` or `appdata.tenant`, by `scope` | `{ scope, key }` | `{ key, value, etag, updatedAt }`, or `null` when the key has no value |
| `appdata.getMany` | by `scope` | `{ scope, keys (1-50) }` | `{ items: [{ key, value, etag, updatedAt }] }`: the keys that have a value |
| `appdata.set` | by `scope` | `{ scope, key, value, ifMatch?, ifNoneMatch?: "*" }` | `{ etag, updatedAt }` |
| `appdata.delete` | by `scope` | `{ scope, key, ifMatch? }` | `{}`, also when the key had no value |
| `appdata.list` | by `scope` | `{ scope, prefix?, cursor?, limit? (1-100) }` | `{ items: [{ key, etag, bytes, updatedAt }], cursor }` |
| `appdata.usage` | `appdata.user` or `appdata.tenant` | `{}` | `{ tenant?, user? }`, each `{ bytes, keys, maxBytes, maxKeys }`, for the scopes granted |
| `errors.report` | none | `{ name?, code?, handled, frames? }` | `{ ok: true }`: see [Error reports](#error-reports) |

The host checks the permission of every request against what the tenant granted, whatever the app claims or the SDK
checked. Requests over the host's rate (20 per second by default) get `rate_limited`.

A request may transfer an `ArrayBuffer` with the message (the `file` of an upload), and an answer may transfer one
back (the `file` of a download), so large files are moved rather than copied.

### Error codes

| Code | Meaning |
|---|---|
| `permission_denied` | the tenant did not grant the permission the method needs |
| `not_supported` | this host does not answer the method (see `capabilities`) |
| `invalid_request` | the params are missing or out of range |
| `rate_limited` | too many requests; try again later |
| `unavailable` | the host cannot answer right now (for example tokens are not available yet, or the app was removed or this version of it is no longer the one the tenant runs) |
| `conflict` | app storage: `ifMatch` or `ifNoneMatch` did not hold, because the item changed or already exists |
| `quota_exceeded` | app storage: the scope or the installation has no room for the write |
| `host_error` | anything else; the message never carries internal details |

A code an app does not know (from a newer host) should be treated as `host_error`; the SDK does that. The SDK adds
three of its own: `not_in_host` (the page is not in a frame), `not_connected` (a call before `init()` finished) and
`timeout` (no answer in time: 10 s for the handshake, 15 s per request, 60 s for tokens, downloads and uploads).

## Rante Graph

`graph.request` calls Rante Graph as the person using the app, in their tenant. The app never gets their session or
a token for it: the host sends the request and passes back Rante Graph's answer.

**Paths.** `path` is relative to `/v1.0/tenants/{tenant}`; the host adds the tenant of the person's session, and the
app cannot name another. Its first segment decides the permission:

| Path | `GET` | `POST`, `PATCH`, `PUT`, `DELETE` |
|---|---|---|
| `/me` | `graph:me.read` | (read-only) |
| `/me/departments`, `/users/{id}/departments` | `graph:departments.read` | (read-only) |
| `/users` | `graph:users.read` | (read-only) |
| `/groups` | `graph:groups.read` | (read-only) |
| `/departments` | `graph:departments.read` | (read-only) |
| `/legalEntities` | `graph:legalentities.read` | (read-only) |
| `/drive` | `graph:drive.read` | `graph:drive.write` |
| `/storage-accounts` | `graph:drive.read` | `graph:drive.write` |

Any other first segment is `not_supported`. A path is 2 to 2048 printable ASCII characters and starts with `/`; it
has no `//`, no `..` and no `.` segment, no `\`, `#` or `?`, no encoded `.`, `/` or `\` (`%2e`, `%2f`, `%5c`, in any
case), does not end with `/`, and is never an absolute URL. Encode names and IDs in it with `encodeURIComponent`. A
path that breaks these rules is `invalid_request`.

**Params.**

| Field | Rules |
|---|---|
| `method` | `GET`, `POST`, `PATCH`, `PUT` or `DELETE` |
| `query` | optional: up to 50 parameters, each a string of at most 2048 characters, a number or a boolean |
| `body` | optional JSON, only with `POST`, `PATCH` or `PUT`; at most 256 KiB as UTF-8 |
| `file` | optional `{ name, type, data: ArrayBuffer }`, only with `POST` and never with a `body`; at most 20 MiB; `name` is 1 to 255 characters without `/`, `\` or control characters |

**Result.** `{ status, body?, file? }`: Rante Graph's status code (100 to 599), its JSON body, and for a download the
file as `{ name, type, data: ArrayBuffer }`. Every answer of Rante Graph, `404` and `403` included, is a result, not
an error, so the app can tell "not found" from "not allowed". The request fails with an error only when the host or
Rante refuses to send it: `invalid_request`, `permission_denied`, `not_supported`, `rate_limited` or `unavailable`.
`Rante.graph.get()` and the other SDK methods return `{ status, ok, body, file }`, where `ok` is a `2xx` status.

Rante checks the tenant's approval and the route again on its own servers. `graph.request` is for the people of the
tenant: when a guest (someone from another company, signed in to the tenant) uses the app, the Rante host answers
every `graph.request` with `permission_denied`, whatever the tenant granted. App storage (`appdata.*`) works for
guests as for anyone else.

`rante-host.js` checks the method, the path and its route, the permission, and the body and file rules before it calls
its `graph.request` handler. Without one (for example in a page that frames an app while you develop it) it answers
`not_supported`: it has no Rante backend.

## App storage

The `appdata.*` methods keep the app's own JSON data at Rante, in one of two scopes, the `scope` param of every method
except `appdata.usage`:

| Scope | Permission | Who shares it | Limit |
|---|---|---|---|
| `user` | `appdata.user` | the person using the app: each person has their own | 5 MiB (5,242,880 bytes) and 2,000 keys per person |
| `tenant` | `appdata.tenant` | everyone in the tenant who uses the app | 50 MiB (52,428,800 bytes) and 20,000 keys |

The whole installation (the tenant scope and every person's) holds at most 250 MiB (262,144,000 bytes). Sizes count
each value as JSON, in UTF-8 bytes.

- **Keys** are 1 to 200 characters of `A-Z a-z 0-9 . _ : / -`, case-sensitive, with no `/` at the start and no `//`.
  In the tenant scope, keys that start with `admin/` can be set or deleted only by a tenant administrator; anyone
  using the app can read them. That is where an app keeps settings the admin chooses.
- **Values** are any JSON value of at most 64 KiB (65,536 bytes).
- **Etags.** Every write gives the item a new `etag`, 11 characters of base64url (8 bytes); treat it as opaque. Pass
  it as `ifMatch` to `appdata.set` or `appdata.delete` to change the item only if nobody changed it since, or pass
  `ifNoneMatch: "*"` to `appdata.set` to write only a key that has no value. When that does not hold the answer is
  `conflict`; `ifMatch` on a key without a value is a `conflict` too.
- **Lists** come in key order (ordinal), up to `limit` (default and at most 100) a page. A full page carries a
  `cursor`; pass it back to get the next page, which may be empty. Otherwise `cursor` is `null`.
- **Errors.** A bad key or a value that is too large is `invalid_request`; a write with no room is `quota_exceeded`;
  an `admin/` key changed by someone else is `permission_denied`; storage of an app that was removed, or of a version
  the tenant no longer runs, is `unavailable`.

`rante-host.js` checks the scope, its permission, keys, values and preconditions before it calls its `appdata.*`
handlers. `createMemoryAppData()` gives handlers that keep the data in memory with the same limits and rules, for
developing an app outside Rante.

## Error reports

`errors.report` tells Rante about an error in the app, so that the app's publisher can see how often it happens. It
needs no permission. A host that takes reports lists `errors.report` in `capabilities`.

**Params.** A report has these fields and no others: no message, no stack text, no free field.

| Field | Rules |
|---|---|
| `name` | optional: 1 to 64 of `A-Z a-z 0-9 _ $ .`, starting with a letter, `_` or `$`, such as `TypeError` |
| `code` | optional: the app's own code for the error, 1 to 64 of `a-z 0-9 _ . -`, such as `save-failed` |
| `handled` | `true` when the app caught the error itself, `false` when nothing did |
| `frames` | optional: at most 5 `{ path, line, column }`, the top of the stack first. `path` is 1 to 256 of `A-Z a-z 0-9 . _ ~ / -`, without the query or the hash: for a bundle app the file relative to its version folder (`assets/app.js`), for an external app its path on the app's origin (`/static/app.js`). `line` and `column` are whole numbers from 0 to 10,000,000 |

A report needs a `name` or a `code`. Anything else is `invalid_request`.

**Result.** `{ ok: true }`, also when the host drops the report. The Rante host takes at most 20 reports a minute from
a frame, and passes the same report (the same name, code and top frame) on to Rante at most once a minute, with a
count of the repeats. Rante also counts errors of its own for the app: the frame could not open, the app did not say
hello within 15 seconds of loading, or the host refused one of the app's requests.

**What the publisher sees.** Counts only: for each kind of error (its name, code and frames), how many times it
happened, in how many tenants and in which versions of the app. Never who it happened to.

**The SDK.** `Rante.reportError(error, { code?, handled? })` sends a report, with `handled: true` unless you say
otherwise. After `Rante.init()`, the SDK also reports the window's `error` and `unhandledrejection` events with
`handled: false`; `Rante.init({ reportErrors: false })` turns that off. It takes the name from `error.name` (or the
type of a thrown value without one, such as `string`), cut to the longest start that the rules above accept (`Error`
when there is none), sends `code` only when it follows the rules, and reads the frames from `error.stack` as V8
(Chrome, Edge), SpiderMonkey (Firefox) and JavaScriptCore (Safari) write it. It keeps only frames on the page's own
origin (`location.origin`), and drops the leading `/{version}/` folder of the version the host opened, the query and
the hash. It never reads the message. It sends nothing to a host without `errors.report`, sends at most 20 reports a
minute, and its promise never rejects.

`rante-host.js` always lists `errors.report`, checks the params, passes the report to its `errors.report` handler
when it has one, and answers `{ ok: true }`.

## Events

The host sends `{ event, data }` on the port:

| Event | Data | When |
|---|---|---|
| `theme.changed` | `{ theme: "light" \| "dark" }` | the person switched Rante's theme |
| `context.changed` | `{}` | the person or tenant changed; call `context.get` again |

## Compatibility

Every window message carries `rante: 1`. A later protocol version will use a new number; hosts keep answering
version 1 apps. New methods and events may be added to version 1 at any time, so apps should check `capabilities`
before calling a method that not every host has, and ignore events they do not know.
