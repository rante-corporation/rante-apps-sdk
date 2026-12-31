# @rante/sdk

The JavaScript SDK for Rante apps. Your app runs in a sandboxed frame inside Rante; the SDK connects it to the Rante
page around it, over `postMessage` and a private `MessageChannel`, and asks for what the tenant allowed.

One file, plain ES2019, no dependencies: `rante-sdk.js`.

## Install

```bash
npm install @rante/sdk
```

```js
import Rante from '@rante/sdk';
```

Or copy `rante-sdk.js` into your app and load it before your own script; it defines `window.Rante`. Bundle apps must
ship the file inside their package: they can load scripts only from their own origin.

## Use

```js
const host = await Rante.init();
// host.permissions: what the tenant's admin granted, e.g. ['user.read', 'tenant.read']
// host.theme: 'light' or 'dark'

const user = await Rante.getUser();      // { id, displayName }   needs "user.read"
const tenant = await Rante.getTenant();  // { id, name }          needs "tenant.read"

const { token, expiresOn } = await Rante.getAccessToken(); // needs "auth.token"
await fetch('https://api.contoso.example/me', { headers: { Authorization: `Bearer ${token}` } });

Rante.on('theme.changed', ({ theme }) => document.documentElement.dataset.theme = theme);
await Rante.notify('Report saved', { kind: 'success' });     // needs "notifications"
await Rante.openUrl('https://contoso.example/help');         // needs "navigation"

// Rante Graph, as the person using the app, in their tenant
const me = await Rante.graph.get('/me');                     // needs "graph:me.read"
if (me.ok) console.log(me.body.displayName);                 // a 404 or 403 is an answer too: check ok or status
const people = await Rante.graph.get('/users', { query: { $top: 20 } }); // needs "graph:users.read"

// The app's own storage at Rante: JSON values under keys, per person ('user') or shared ('tenant')
const { etag } = await Rante.data.set('user', 'settings', { compact: true }); // needs "appdata.user"
const item = await Rante.data.get('user', 'settings');       // { key, value, etag, updatedAt } or null
await Rante.data.set('user', 'settings', { compact: false }, { ifMatch: etag }); // 'conflict' if it changed since

// Errors: uncaught ones are reported by themselves; report the ones you catch, with your own code
try { await save(); } catch (err) { Rante.reportError(err, { code: 'save-failed' }); } // never sends the message
```

Ask for permissions in your [manifest.json](../../docs/manifest.md#permissions). A call without the permission fails
with `code: 'permission_denied'`; Rante's host refuses it as well, whatever the app sends.

## API

| Method | Returns | Notes |
|---|---|---|
| `init(options?)` | `Promise<HostInfo>` | Connects to Rante. Options: `appId` (your client ID, checked by the host), `timeoutMs` (10000), `ready` (true: tell Rante the app loaded as soon as it connects), `autoResize` (false: report the page height whenever it changes), `hostOrigins` (`['https://portal.rante.com']`), `reportErrors` (true: report uncaught errors and unhandled promise rejections, see [Error reports](#error-reports)). Later calls return the same promise. |
| `getHostInfo()` | `HostInfo \| null` | `{ protocol, host, app, permissions, capabilities, locale, theme }` |
| `isConnected()` | `boolean` | |
| `hasPermission(scope)` | `boolean` | Whether the tenant granted the scope. |
| `supports(method)` | `boolean` | Whether this host answers a protocol method, e.g. `'auth.getToken'`. |
| `getContext()` | `Promise<{ locale, theme, user?, tenant? }>` | Only what the permissions allow. |
| `getUser()` | `Promise<{ id, displayName, email? }>` | `user.read`; `email` with `user.email`. |
| `getTenant()` | `Promise<{ id, name }>` | `tenant.read`. |
| `getAccessToken({ forceRefresh? })` | `Promise<{ token, expiresOn }>` | `auth.token`. A JWT from login.rante.com, `aud` = your client ID; cached until a minute before `expiresOn`. Validate it on your server. |
| `notify(message, { kind? })` | `Promise<void>` | `notifications`. `kind`: `info` (default), `success`, `warning`, `error`. |
| `openUrl(url, { target? })` | `Promise<void>` | `navigation`. `https://` only; `target` `blank` (new tab, default) or `self` (a Rante page). |
| `graph.get(path, { query?, timeoutMs? })` | `Promise<{ status, ok, body?, file? }>` | Rante Graph, as the person using the app. `path` is relative to their tenant, such as `/me`, `/users/{id}` or `/drive/...`; its first segment decides the `graph:` permission ([routes](../../docs/protocol.md#rante-graph)). Every Rante Graph status is a result; `ok` is a `2xx`. For a guest from another company it fails with `permission_denied`. |
| `graph.post(path, body?, options?)`, `graph.patch(...)`, `graph.put(...)` | same | A JSON `body` of at most 256 KiB. |
| `graph.delete(path, options?)` | same | |
| `graph.download(path, options?)` | same, with `file: { name, type, data: ArrayBuffer }` | A GET with a 60 s timeout. |
| `graph.upload(path, file, { name?, type?, query?, timeoutMs? })` | same | A POST that sends a `Blob`, `File`, `ArrayBuffer` or typed array (at most 20 MiB) and no JSON body. The SDK sends a copy; your buffer stays usable. |
| `data.get(scope, key)` | `Promise<{ key, value, etag, updatedAt } \| null>` | `scope` is `'user'` (`appdata.user`) or `'tenant'` (`appdata.tenant`). Keys: 1 to 200 of `A-Z a-z 0-9 . _ : / -`, no `/` at the start, no `//`. |
| `data.getMany(scope, keys)` | `Promise<Item[]>` | Up to 50 keys; only the keys that have a value. |
| `data.set(scope, key, value, { ifMatch?, ifNoneMatch? })` | `Promise<{ etag, updatedAt }>` | A JSON value of at most 64 KiB. `ifMatch: etag` writes only if the item did not change; `ifNoneMatch: '*'` only if the key has no value. Otherwise `conflict`; a full scope is `quota_exceeded`. |
| `data.delete(scope, key, { ifMatch? })` | `Promise<void>` | A key without a value is fine, unless `ifMatch` is given. |
| `data.list(scope, { prefix?, cursor?, limit? })` | `Promise<{ items: [{ key, etag, bytes, updatedAt }], cursor }>` | In key order, up to 100 a page; pass `cursor` back for the next page until it is `null`. |
| `data.usage()` | `Promise<{ tenant?, user? }>` | `{ bytes, keys, maxBytes, maxKeys }` for each granted scope. |
| `reportError(error, { code?, handled? })` | `Promise<void>` | No permission. Sends the error's name, your `code` (1 to 64 of `a-z 0-9 _ . -`), `handled` (default true) and up to 5 file:line frames of your own files; never the message. Never rejects; sends nothing when the host does not support `errors.report`. See [Error reports](#error-reports). |
| `resize(height?)` | `Promise<void>` | Measures the page when `height` is omitted. |
| `setTitle(title)` | `Promise<void>` | Up to 100 characters. |
| `ready()` | `Promise<void>` | After `init({ ready: false })`, when your app has rendered. |
| `on(event, handler)` | `() => void` | Events: `theme.changed` `{ theme }`, `context.changed` `{}`. Returns an unsubscribe function. |
| `off(event, handler)` | | |
| `request(method, params?, { timeoutMs?, transfer? })` | `Promise<any>` | A raw [protocol](../../docs/protocol.md) call. `transfer` moves `ArrayBuffer`s to the host instead of copying them. |
| `disconnect()` | | Closes the connection. |

Errors are `RanteError` objects with a `code`: `not_in_host`, `not_connected`, `timeout`, `permission_denied`,
`not_supported`, `invalid_request`, `rate_limited`, `unavailable`, `conflict`, `quota_exceeded`, `host_error`. A code
from a newer host that this SDK does not know arrives as `host_error`, with the host's message.

## Things to know

- **Bundle apps** (served from `gallerycdn.rante.com`) run in an opaque origin: no cookies, `localStorage`,
  IndexedDB or workers, and routing must use the URL hash. Keep data in `Rante.data` instead. See
  [the security model](../../docs/security.md).
- `connect` in the manifest cannot list `rante.com` or its subdomains: reach Rante through `Rante.graph` and
  `Rante.data`, never with `fetch`.
- Rante opens a bundle app's page at `?rante_frame=<token>`. The SDK reads the token when `rante-sdk.js` loads and
  sends it with its hello; load the SDK before code that rewrites the address. Links between your own pages must keep
  `?rante_frame=<the same token>`, and stop working once it expires (after at most 600 seconds; a reload of the app
  gets a new one). See [the protocol](../../docs/protocol.md#bundle-apps).
- **External apps** are third-party frames: browsers block or partition their cookies. Use `getAccessToken()`.
- The SDK talks only to `https://portal.rante.com`. Outside Rante, `init()` fails with `not_in_host` (no parent
  frame) or `timeout`.

## Error reports

Rante shows an app's publisher how often its errors happen. After `init()`, the SDK reports uncaught errors and
unhandled promise rejections by itself (`handled: false`), and `reportError()` reports the ones your code catches.

What a report holds, and all it holds:

- the error's name: the longest start of `error.name` (or of the type of a thrown value without one, such as
  `string`) that Rante accepts, up to 64 of `A-Z a-z 0-9 _ $ .` starting with a letter, `_` or `$`; `Error` when
  there is none;
- your `code`, when it is 1 to 64 of `a-z 0-9 _ . -`;
- whether it was handled;
- up to 5 frames of `error.stack` (as Chrome, Edge, Firefox and Safari write it) in your own files: only files on
  your page's own origin, as `{ path, line, column }`. A bundle app's path is relative to its version folder
  (`assets/app.js`); the query and the hash are dropped.

**Never the message**, the rest of the stack, or anything else the error holds: the SDK does not read them.

Publishers see counts only: how often each kind of error happened, in how many tenants and in which versions of the
app, never who it happened to. The SDK sends at most 20 reports a minute, and only to a host that lists
`errors.report` in its capabilities.

To turn off the automatic reports, call `Rante.init({ reportErrors: false })`; then only the errors you pass to
`reportError()` are reported. Details: [the protocol](../../docs/protocol.md#error-reports) and
[the security model](../../docs/security.md#error-reports).

## Host bridge

`@rante/sdk/host` (`rante-host.js`) is the other side of the protocol: the reference for the code Rante's pages use
to answer apps. It is published so the protocol can be read and tested end to end; apps do not need it.

```js
import { createBridge, createBundleBridge, bundleFrameTarget, frameAttributes } from '@rante/sdk/host';
```

`createBridge` answers an external app on its own origin. `createBundleBridge` answers a bundle app for one frame
load: `bundleFrameTarget` first checks the gallery address and its `rante_frame` token, and the bridge then accepts a
hello only from its iframe, with the origin `"null"` and that token, and answers with the target `"*"`.

To try an app's data calls outside Rante, give the bridge the handlers of `createMemoryAppData()`: `Rante.data` then
works from memory, with the limits and rules of Rante's own app storage (`APPDATA_LIMITS`). Options: `userId` (who is
using the app), `tenantAdmin` (whether they may change `admin/` keys), and `limits` to lower a quota and see how the
app handles `quota_exceeded`. `Rante.graph` needs Rante itself: without a `graph.request` handler the bridge answers
`not_supported`. The bridge always advertises `errors.report`, checks each report and answers `{ ok: true }`; give it
an `errors.report` handler to see the reports while you develop.

```js
import { createBundleBridge, createMemoryAppData } from '@rante/sdk/host';
const store = createMemoryAppData({ userId: 'dev-1' });
createBundleBridge({ /* ... */ permissions: ['appdata.user'], handlers: { ...store.handlers } });
```
