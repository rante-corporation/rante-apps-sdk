# Security model

Rante runs third-party code next to people's Rante sessions. These are the rules that keep that code away from
Rante's cookies, from other apps and from data the tenant did not grant.

## Two ways to host an app

| | Bundle (platform-hosted) | External (developer-hosted) |
|---|---|---|
| Where the code lives | Your static files, uploaded as a `.rante` package into a Rante Storage account you choose | Your own HTTPS server |
| Address in the frame | `https://{app}.gallerycdn.rante.com/{version}/{entryPoint}`, where `{app}` is your client ID without dashes | your `entryPoint` URL |
| Reviewed by Rante | every version: manifest, permissions and files | every version: manifest, permissions and URL |
| Can change without review | no: Rante serves only files matching the SHA-256 recorded at upload | your server's content (the URL and permissions cannot) |

## Isolation

**One origin per app.** Each bundle app has its own host name under `gallerycdn.rante.com`, so the browser's
same-origin policy keeps apps apart from each other and from `portal.rante.com`.

**Bundle apps run in an opaque origin.** `gallerycdn.rante.com` belongs to the same site as Rante itself, so a bundle
app's frame is sandboxed without `allow-same-origin`, and every file Rante serves for it carries the same sandbox in
its `Content-Security-Policy`, even when someone opens the file directly in a tab. The app's code then has an opaque
origin: it cannot read or set any `rante.com` cookie, and its requests to Rante never carry the person's session.
What that means while you build the app:

- `document.cookie`, `localStorage`, `sessionStorage`, IndexedDB, service workers and Web Workers are not available.
  Keep state in memory, in the app's own storage at Rante with `Rante.data` (the `appdata.user` or `appdata.tenant`
  permission), or on your API with a token from `Rante.getAccessToken()`.
- Use hash-based routing (`/#/settings`). `history.pushState` with a new URL is refused in an opaque origin.
  React Router: `createHashRouter`. Vue Router: `createWebHashHistory`. Angular: `withHashLocation()`.
- Rante opens your page at `?rante_frame=<token>`, and the gallery serves a page only with a valid token. Links between
  your own pages must keep that query, and stop working once the token expires (after at most 600 seconds); see
  [protocol.md](protocol.md#bundle-apps).
- Your own files are cross-origin to your page, so Rante serves them with `Access-Control-Allow-Origin: *`; module
  scripts (`<script type="module" crossorigin>`), `fetch('./data.json')` and fonts work as usual.

**External apps** are on your own domain, which is a different site from `rante.com`, so their frame keeps its
origin (`allow-same-origin`) and they can use storage. Browsers treat the frame as third-party, though: cookies set by
your server inside the frame are blocked or partitioned in most browsers. Authenticate with
`Rante.getAccessToken()` instead of cookies.

## The frame

A bundle app's frame:

```html
<iframe src="https://{app}.gallerycdn.rante.com/1.0.0/index.html?rante_frame=<token>"
        sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
        allow="clipboard-write"            (only with the clipboard.write permission)
        referrerpolicy="no-referrer"></iframe>
```

- The sandbox flags are exactly the ones in the gallery's own `Content-Security-Policy` sandbox (below). A frame's
  effective sandbox is the intersection of the two, so listing another flag would change nothing.
- Never `allow-same-origin`: even if the frame ever held a page from Rante's own site (a wrong address, a redirect),
  that page would stay opaque, so it could not lift its own sandbox and act as the Rante page with the person's
  session.
- No `allow-popups-to-escape-sandbox`: pop-ups a bundle app opens stay sandboxed, with an opaque origin. To open
  another site normally, use `Rante.openUrl()` (the `navigation` permission): the host asks the person and opens the
  address in a new tab itself.
- `referrerpolicy="no-referrer"`: the address carries the frame token (see [protocol.md](protocol.md#bundle-apps)),
  which must not leave in a `Referer` header.

External apps' frames add `allow-same-origin`, because they run on their own origin and keep their own storage, and
use `referrerpolicy="strict-origin"`. Rante never frames an external app whose address is on `rante.com` or one of
its subdomains. No app gets `allow-top-navigation` (it cannot navigate the Rante page away), camera, microphone,
location or payment features.

## What Rante serves with a bundle app's files

Every response, errors included:

```
Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads;
  default-src 'none'; script-src {self} 'wasm-unsafe-eval'; style-src {self} 'unsafe-inline';
  img-src {self} data: blob: {connect}; media-src {self} data: blob: {connect}; font-src {self} data:;
  connect-src {self} {connect}; manifest-src {self}; form-action {connect or 'none'};
  base-uri 'none'; object-src 'none'; frame-src 'none'; worker-src 'none';
  frame-ancestors https://portal.rante.com
Cross-Origin-Resource-Policy: cross-origin
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=()
Vary: Sec-Fetch-Mode, Sec-Fetch-Dest
```

A file that is served also carries `ETag: "<the file's SHA-256, in hex>"`, and then:

```
A page, opened in the frame with its frame token:
Cache-Control: no-store

Any other file (scripts, styles, images, fonts, data):
Cache-Control: public, max-age=300
Access-Control-Allow-Origin: *
```

An error has an empty `{connect}`, `Cache-Control: no-store`, and no `Access-Control-Allow-Origin` or `ETag`.

`{self}` is the app's own origin and `{connect}` the manifest's `connect` list. In practice:

- Scripts load only from your package: no inline `<script>` blocks, no `eval`, no scripts from CDNs. Bundle every
  library into your build. (Create React App: `INLINE_RUNTIME_CHUNK=false`. Vite builds need no change.)
- Your code can call only the origins in `connect`, and load images and media only from your package and those
  origins. Reviewers see that list, and the tenant's admin approves it when installing the app and whenever a new
  version adds an origin the tenant has not approved (see [manifest.md](manifest.md#permissions)).
- Other sites cannot frame your app; only Rante can.
- Requests to the gallery carry no cookies that reach your code, and responses never set any.
- Pages are never cached, because each opening needs a fresh frame token. Your other files are cached for five
  minutes, and then the browser checks them again with their `ETag`. Each version has its own path (`/1.0.0/...`), so
  a new version never gets an old version's files.
- Request your files (everything but pages) without a query string: the gallery answers `404` for `app.js?v=2`. File
  names with a content hash (`app.3f9a1c.js`), as build tools make them, work as usual.

## Data the app can get

Only through the SDK, and only what the tenant's admin granted from the manifest's `permissions` (see
[manifest.md](manifest.md#permissions)). The host checks every request itself; the SDK's own check is a convenience.
Everything the host returns is filtered by the granted permissions, whatever the handler produced.

**Data permissions** (`graph:` and `appdata.`, see [manifest.md](manifest.md#data-permissions)) go through the host
too. Rante sends each Rante Graph or app storage request itself, as the person using the app and in their tenant, and
passes back only the answer: the app never gets the person's session, cookies or a token for Rante Graph, and cannot
name another tenant. Rante checks the approval and the route again on its own servers.

Know what a data permission means before you approve one, as an admin, or ask for one, as a publisher:

- **Once an app can read data, its publisher can get it.** The `connect` list in the `Content-Security-Policy`
  limits only `fetch`, `XMLHttpRequest`, `EventSource` and WebSockets. It does not limit navigation: the app can load
  another address in its own frame, open a pop-up, or show a link, each with data in the address. The sandbox stops
  the app from navigating the Rante page itself, not from leaving with what it read.
- So the safeguards are people: Rante staff review every version of a bundle app, its files included, and the admin
  approves each data permission. An external app's code is on its publisher's server and can change after review;
  approve data permissions for an external app only if you trust its publisher.
- **App storage is the app's, not a boundary between people.** The `tenant` scope is shared by everyone in the
  tenant who uses the app, and the app decides what it shows to whom. Keep in the `user` scope what only one person
  should see, and treat the `tenant` scope as readable by every user of the app. Only `admin/` keys in the `tenant`
  scope are kept for tenant administrators to change.

Tokens from `Rante.getAccessToken()` are issued by `login.rante.com` for the signed-in person, with the app's client
ID as `aud`. Validate them on your server before trusting anything in them: the signature against the keys at the
`jwks_uri` of `https://login.rante.com/common/v2.0/.well-known/openid-configuration`, then `iss`, `aud`, `exp`, and
`tid` for the tenant.

## Error reports

An app reports its errors with `Rante.reportError()`, and after `Rante.init()` the SDK reports uncaught errors and
unhandled promise rejections by itself (see [protocol.md](protocol.md#error-reports)). A report holds only:

- the error's name, such as `TypeError`: at most 64 of `A-Z a-z 0-9 _ $ .`;
- the app's own code for it, when it gives one: at most 64 of `a-z 0-9 _ . -`;
- whether the app handled it;
- up to 5 frames of its stack, each a file on the app's own origin as `path`, `line` and `column`, without the query
  or the hash.

**Never the message**, the rest of the stack, or anything else the error holds: the SDK does not read them, and the
host refuses a report with any other field or shape. Frames in files of other origins (a CDN, a browser extension)
are left out.

A report goes from the frame to the app's publisher, so it carries no free text, and the host caps it: at most 20
reports a minute from a frame, and the same report at most once a minute, with a count. The publisher sees counts
only: how often each kind of error happened, in how many tenants and in which versions of the app, never who it
happened to.

To turn off the automatic reports, call `Rante.init({ reportErrors: false })`; then only the errors the app passes to
`Rante.reportError()` are reported.

## Lifecycle events

When the publisher registers an endpoint, Rante sends the app's server signed [lifecycle events](events.md): the app
was installed, approved, turned off or on, removed; who can use it changed; its data at Rante was closed or deleted;
someone who could use it left the tenant.

- Events carry only IDs, codes, counts and times (and, in approval events, the permissions and origins of the app's
  own manifest): never names, email addresses, app data values or tokens. A removed person's ID goes only to the
  apps that person could use. The tenant's admin is told this where they install and approve the app.
- They are signed with ES256 by a key used for nothing else, with its own issuer, JWKS and `typ` (`secevent+jwt`).
  An access token verifier refuses an event, and the event verifier refuses an access token.
- Rante sends them only to a verified `https://` address on port 443 with a public host name, checks the address it
  connects to on every attempt, and follows no redirects.
- Events are not access control: the token checks above decide what a person can do.

## The handshake

The SDK sends its hello only to `https://portal.rante.com` and never to `"*"`, accepts the answer only from its
parent window and that origin, and moves everything else to a private `MessageChannel`. The host accepts a hello
only from the iframe it created and for the app it opened:

- **External apps:** from that iframe's exact origin; the answer goes to that origin.
- **Bundle apps:** the document is opaque, so its hello arrives with the origin `"null"`, and the answer can only be
  posted with the target `"*"`. The host makes up for the missing origin with the frame token: it loads the app at
  `?rante_frame=<token>`, a token issued for that one frame load that expires after at most 600 seconds, and accepts
  only a hello whose `frame` field carries it. `event.source` proves the hello came from the host's own iframe, and
  the token proves it came from the page the gallery served for this load, not from another site's page that the app
  navigated to and that sandboxed itself. The answer is posted only to that iframe's window, right after such a hello.
  The token never leaves in a `Referer` header: the gallery and the frame both use `no-referrer`.

Details: [protocol.md](protocol.md#bundle-apps).

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md): report it privately through GitHub, not in a public issue.
