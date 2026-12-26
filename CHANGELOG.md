# Changelog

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
