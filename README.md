# Rante Apps SDK

Build apps that run inside [Rante](https://rante.com): in the **My apps** page of the Rante Portal, in a sandboxed
frame, for the tenants that install them from the Rante marketplace.

| Package | What it is |
|---|---|
| [`@rante/sdk`](packages/sdk) | The JavaScript SDK your app uses to talk to Rante: the signed-in person, the tenant, access tokens for your API, Rante Graph data, the app's own storage, notifications, theme, error reports. `postMessage` under the hood. |
| [`@rante/cli`](packages/cli) | The `rante` command: create `manifest.json`, check your app, and pack a static app into a `.rante` package. |

Both are plain JavaScript with no dependencies. Status: **@rante/sdk 0.4.0 and @rante/cli 0.2.0, not yet on npm.**
Rante's hosting of apps is being built to the design in [docs/](docs); until it is live the SDK has no host to
connect to.

**Server SDKs.** Your app's backend checks the access tokens the SDK hands out (see [docs/tokens.md](docs/tokens.md))
with the server SDK for its language: [Node.js](https://github.com/rante-corporation/rante-apps-sdk-node),
[Python](https://github.com/rante-corporation/rante-apps-sdk-python), [.NET](https://github.com/rante-corporation/rante-apps-sdk-dotnet),
[Java](https://github.com/rante-corporation/rante-apps-sdk-java), [Go](https://github.com/rante-corporation/rante-apps-sdk-go) or
[PHP](https://github.com/rante-corporation/rante-apps-sdk-php). The same SDKs verify the signed lifecycle events Rante
can send your server when a tenant installs, approves, turns off or removes your app, or when someone who could use it
leaves the tenant (see [docs/events.md](docs/events.md)).

## Two ways to host an app

**Bundle (Rante hosts it).** Build your app into static files, add a `manifest.json`, and pack the folder:

```bash
npx @rante/cli init public --id <your-app-id> --name "Expense Tracker"
npm run build                       # your build writes index.html, JS and CSS into dist/ and copies public/ there
npx @rante/cli pack dist            # writes expense-tracker-1.0.0.rante
```

`manifest.json` goes in a folder your build copies into its output, such as Vite's `public/`: most builds empty
`dist/` first, so a manifest written there would be deleted. An app with no build step keeps it next to its
`index.html`.

Upload the `.rante` file in the Rante Portal (Developers > Apps > Hosting) and choose the Rante Storage account it
goes into. Rante checks the package, stores its files under `apps/{id}/{version}/`, and serves each app from its own
origin, `https://{app}.gallerycdn.rante.com`.

Rante opens a bundle app's page at `?rante_frame=<token>`, a frame token issued for that one opening of the app. The
SDK sends it back to Rante to prove the page is the one Rante framed, and the gallery serves a page only with a valid
token. If your app has more than one HTML page, **keep `?rante_frame=<the same token>` on the links between your own
pages**. The token expires after at most 600 seconds; after that, such a link fails until the person reloads the app,
which gets a new token. Single-page apps with hash routing (`/#/settings`) are not affected once they have loaded,
and files your page loads (scripts, styles, images, `fetch`) need no token. Details:
[docs/protocol.md](docs/protocol.md#bundle-apps).

**External (you host it).** Register a `manifest.json` whose `entryPoint` is your HTTPS address. Rante opens it in a
sandboxed frame. See [examples/hello-external](examples/hello-external).

Either way, your app's page uses the SDK:

```html
<script src="rante-sdk.js"></script>
<script src="app.js"></script>
```

```js
const host = await Rante.init();
const user = await Rante.getUser();           // permission "user.read"
const tenant = await Rante.getTenant();       // permission "tenant.read"
const { token } = await Rante.getAccessToken(); // permission "auth.token": send it to your API
const me = await Rante.graph.get('/me');      // permission "graph:me.read": Rante Graph, as the person using the app
await Rante.data.set('user', 'settings', { compact: true }); // permission "appdata.user": the app's own storage
```

## Documentation

- [manifest.json](docs/manifest.md): every field and permission.
- [The .rante package format](docs/package-format.md): the layout, the limits, and the checks Rante runs on uploads.
- [The protocol](docs/protocol.md): the handshake, requests, events and error codes between your frame and Rante.
- [Security model](docs/security.md): per-app origins, the sandbox, the Content-Security-Policy, what an app can
  and cannot reach.
- [App access tokens](docs/tokens.md): the token `Rante.getAccessToken()` returns, and how your API checks it.
- [Lifecycle events](docs/events.md): the signed events Rante sends your app's server, every event type, how to
  register an endpoint, verify an event and answer it.
- [JSON Schema for manifest.json](schema/manifest.schema.json) and
  [for lifecycle events](schema/events.schema.json).
- Examples: [hello-bundle](examples/hello-bundle) (a complete static app),
  [notes-bundle](examples/notes-bundle) (notes kept with `Rante.data`, a greeting from `Rante.graph`),
  [hello-external](examples/hello-external) and [events-receiver](examples/events-receiver) (a lifecycle events
  receiver, with links to each server SDK's).

## Developing this repository

Node.js 20 or later; there is nothing to install.

```bash
npm test
npm run pack:example
```

## License

[MIT](LICENSE). Report security problems privately as described in [SECURITY.md](SECURITY.md).
