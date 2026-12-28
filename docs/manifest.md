# manifest.json

Every Rante app has a `manifest.json`. A **bundle** app (Rante hosts its static files) keeps it at the root of its
`.rante` package. An **external** app (you host it on your own HTTPS server) registers it on its own in the Rante
Portal under **Developers > Apps > Hosting**.

Create one with the CLI, in a folder your build copies into its output (such as Vite's `public/`; a build that empties
`dist/` would delete a manifest written there):

```bash
npx @rante/cli init public --id <your-app-id> --name "Expense Tracker"
```

## Bundle app

```json
{
  "$schema": "https://raw.githubusercontent.com/rante-corporation/rante-apps-sdk/main/schema/manifest.schema.json",
  "manifestVersion": 1,
  "id": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
  "name": "Expense Tracker",
  "version": "1.0.0",
  "description": "Track your team's expenses.",
  "author": { "name": "Contoso Ltd", "url": "https://contoso.example" },
  "hosting": "bundle",
  "entryPoint": "index.html",
  "icon": "icon.svg",
  "permissions": ["user.read", "tenant.read", "auth.token"],
  "connect": ["https://api.contoso.example"]
}
```

## External app

```json
{
  "manifestVersion": 1,
  "id": "3f2b8c1e-7d4a-4e9b-a6c5-1d2e3f4a5b6c",
  "name": "Contoso CRM",
  "version": "2.3.0",
  "hosting": "external",
  "entryPoint": "https://crm.contoso.example/rante",
  "icon": "https://crm.contoso.example/icon-128.png",
  "permissions": ["user.read", "tenant.read", "auth.token"]
}
```

## Fields

| Field | Required | Rules |
|---|---|---|
| `$schema` | no | Any string. Point it at the schema above to get completion in your editor. |
| `manifestVersion` | yes | `1`. |
| `id` | yes | Your app's **Application (client) ID**, a GUID, from the Rante Portal (Developers > Apps). Rante checks that the person uploading or registering the manifest manages that app. |
| `name` | yes | 1 to 60 characters, no spaces at the start or end, no control or invisible formatting characters. |
| `version` | yes | A [semantic version](https://semver.org): `MAJOR.MINOR.PATCH`, optionally `-prerelease` (for example `1.2.0-beta.1`). No `+build` part. Every upload or registration needs a version Rante has not seen for the app; a version is never replaced. |
| `description` | no | Up to 500 characters; line breaks allowed. |
| `author` | no | `{ "name", "email"?, "url"? }`. `name` up to 100 characters; `email` an email address without control or invisible formatting characters; `url` an `https://` address with a public host name (the rules of an external `entryPoint`). |
| `hosting` | yes | `"bundle"` or `"external"`. |
| `entryPoint` | yes | **bundle:** the `.html` or `.htm` file inside the package that Rante opens, for example `index.html` or `app/index.html`. It follows the [path rules](package-format.md#paths). **external:** the `https://` URL Rante loads in the frame. It needs a public host name (no `localhost`, no IP address, no dot at the end, and a last part that starts with a letter, such as `.com`), no user name or password and no `#fragment`. |
| `icon` | no | **bundle:** a `.png`, `.svg`, `.jpg`, `.jpeg` or `.webp` file inside the package. **external:** an `https://` URL with the rules of an external `entryPoint`. Without one, Rante uses the store listing's icon. |
| `permissions` | no | The scopes below, each at most once. Default: none. |
| `connect` | no | **Bundle apps only.** Up to 20 origins the app may call with `fetch`, `XMLHttpRequest`, `EventSource` or WebSockets: `https://host[:port]` or `wss://host[:port]`, lowercase, no path. `https://*.example.com` allows the subdomains of `example.com` (a wildcard needs at least two labels after `*.`). Rante puts these in the app's `Content-Security-Policy: connect-src`; anything else is blocked by the browser. `rante.com` and its subdomains are refused (`connect_host_not_allowed`): an app calls Rante through the host bridge (`Rante.graph`, `Rante.data`), never with `fetch`. |

Unknown fields are errors, so a typo such as `permisions` is caught instead of ignored. Two fields with the same name
are an error as well.

## Permissions

The tenant's admin sees these in plain words when installing the app, together with where the app runs (Rante for a
bundle app, your server's origin for an external app) and the origins in `connect`, and approves them all. The
Rante host refuses every request that needs a permission the tenant did not grant, whatever the app sends.

| Scope | What the app can do | SDK |
|---|---|---|
| `user.read` | Read the signed-in person's ID and display name | `Rante.getUser()` |
| `user.email` | Read the signed-in person's email address | `Rante.getContext().user.email` |
| `tenant.read` | Read the active tenant's ID and name | `Rante.getTenant()` |
| `auth.token` | Get access tokens for the app's own API, issued by login.rante.com | `Rante.getAccessToken()` |
| `notifications` | Show notifications in Rante | `Rante.notify()` |
| `navigation` | Open Rante pages, and external links in a new tab | `Rante.openUrl()` |
| `clipboard.write` | Write to the clipboard (the frame gets `allow="clipboard-write"`) | `navigator.clipboard.writeText()` |

### Data permissions

These let the app read the company's data in Rante Graph and keep its own data at Rante, through the Rante host,
while someone has the app open. Every call runs as the person using the app, in their tenant: the app never gets
more than that person can see or change, and never their session. The tenant's admin sees them marked as data
permissions when installing the app.

| Scope | What the app can do | SDK |
|---|---|---|
| `graph:me.read` | Read the full profile of the person using it | `Rante.graph.get('/me')` |
| `graph:users.read` | Read the people in your company (names, email addresses, profile fields) | `Rante.graph.get('/users')` |
| `graph:groups.read` | Read your company's groups and who is in them | `Rante.graph.get('/groups')` |
| `graph:departments.read` | Read your company's departments and who is in them | `Rante.graph.get('/departments')`, `/me/departments`, `/users/{id}/departments` |
| `graph:legalentities.read` | Read your company's legal entities | `Rante.graph.get('/legalEntities')` |
| `graph:drive.read` | Read files in the person's Rante Drive and in storage accounts they can open | `Rante.graph.get('/drive/...')`, `Rante.graph.download()` |
| `graph:drive.write` | Add and change files in the person's Rante Drive and in storage accounts they can change | `Rante.graph.post()`, `patch()`, `put()`, `delete()`, `upload()` under `/drive` and `/storage-accounts` |
| `appdata.user` | Keep its own data for each person who uses it (up to 5 MB each) | `Rante.data.*('user', ...)` |
| `appdata.tenant` | Keep its own data, shared by everyone in your company who uses it (up to 50 MB) | `Rante.data.*('tenant', ...)` |

`graph:drive.write` does not include `graph:drive.read`; an app that lists files before changing them asks for both.
For a guest (someone from another company, signed in to the tenant) the `graph:` permissions do not apply: Rante
answers their `Rante.graph` calls with `permission_denied`. The `appdata.` permissions work for guests as for anyone
else.
Any other `graph:` name (such as `graph:users.write`) is refused with `permission_not_available`: "graph:users.write
is not available to hosted apps yet." The routes, limits and errors are in [protocol.md](protocol.md#rante-graph).

Rante reviews every new version. When a new version needs something an installed tenant has not approved (a
permission, an origin in `connect`, a move between bundle and external hosting, or an external `entryPoint` on
another host or port), that tenant gets the newest version within what its admin has approved, until the admin
approves the change. Removing permissions or origins never needs approval, and neither does a new path or query
for an external `entryPoint` that keeps its host and port, written the same way. Rante compares origins literally:
`https://api.example.com:443` is new after `https://api.example.com`, and so is `https://api.example.com` after
`https://*.example.com`.

Graph data the app reads or writes through the Rante host is in the manifest (`graph:` permissions). Graph access
from your own servers belongs to the app registration's API permissions.

## Errors

`rante validate`, `rante pack` and Rante's servers report each problem with the field it is in (such as
`permissions[1]` or `connect[0]`), a message, and one of these codes:

| Code | Meaning |
|---|---|
| `manifest_invalid` | The field breaks a rule above: a missing or unknown field, a bad value, an unknown permission, a value listed twice. |
| `permission_not_available` | A `graph:` permission that hosted apps cannot have yet: "`<name>` is not available to hosted apps yet." |
| `connect_host_not_allowed` | An origin in `connect` on `rante.com` or one of its subdomains: "Rante's own addresses can't be in connect; call Rante through the host bridge." |

A `manifest.json` that is not strict JSON (comments, a trailing comma, a field twice, invalid UTF-8) is
`manifest_invalid_json`; see [package-format.md](package-format.md).

## Checking a manifest

```bash
npx @rante/cli validate manifest.json   # just the manifest (external apps)
npx @rante/cli validate dist            # a bundle folder, as "rante pack" would check it
npx @rante/cli validate app-1.0.0.rante # a package, as Rante's servers check uploads
```
