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

The host checks the permission of every request against what the tenant granted, whatever the app claims or the SDK
checked. Requests over the host's rate (20 per second by default) get `rate_limited`.

### Error codes

| Code | Meaning |
|---|---|
| `permission_denied` | the tenant did not grant the permission the method needs |
| `not_supported` | this host does not answer the method (see `capabilities`) |
| `invalid_request` | the params are missing or out of range |
| `rate_limited` | too many requests; try again later |
| `unavailable` | the host cannot answer right now (for example tokens are not available yet) |
| `host_error` | anything else; the message never carries internal details |

The SDK adds three of its own: `not_in_host` (the page is not in a frame), `not_connected` (a call before `init()`
finished) and `timeout` (no answer in time: 10 s for the handshake, 15 s per request, 60 s for tokens).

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
