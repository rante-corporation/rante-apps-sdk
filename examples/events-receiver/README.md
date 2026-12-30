# A lifecycle events receiver

Rante sends your app's server signed [lifecycle events](../../docs/events.md) when something changes for an
installation of your app. This page walks through a receiver. Each server SDK has a complete one, answering at
`/rante/events`:

| Language | Example |
|---|---|
| Node.js | [examples/events-worker](https://github.com/rante-corporation/rante-apps-sdk-node/tree/main/examples/events-worker) (a Cloudflare Worker) and [examples/external-app](https://github.com/rante-corporation/rante-apps-sdk-node/tree/main/examples/external-app) (`POST /rante/events`) |
| .NET | [examples/AspNetCore](https://github.com/rante-corporation/rante-apps-sdk-dotnet/tree/main/examples/AspNetCore) |
| Python | [examples/flask](https://github.com/rante-corporation/rante-apps-sdk-python/tree/main/examples/flask) |
| Java | [examples/httpserver](https://github.com/rante-corporation/rante-apps-sdk-java/tree/main/examples/httpserver) |
| Go | [examples/nethttp](https://github.com/rante-corporation/rante-apps-sdk-go/tree/main/examples/nethttp) |
| PHP | [examples/builtin-server](https://github.com/rante-corporation/rante-apps-sdk-php/tree/main/examples/builtin-server) |

## The steps

```
POST /rante/events
  body = the request body as text, at most 64 KiB      too large: 400 {"err": "invalid_request", ...}
  event = verifier.verify(body)                         refused: 400 {"err": <its code>, "description": ...}
  if event.type is "app.events.verify":
      answer 200 {"challenge": event.data.challenge}
  if event.id was handled before:
      answer 202                                         a repeat: do nothing again
  handle the event, or queue it
  remember event.id for at least 7 days
  answer 202
```

1. **The request.** Rante sends `POST` with `Content-Type: application/secevent+jwt`. The body is the token and
   nothing else. Read it as text and stop reading after 64 KiB (65,536 characters): Rante's tokens are at most 16 KiB.
   Do not trust the `Rante-Event-Id`, `Rante-Event-Type` or `Rante-Delivery-Attempt` headers; they are not signed.

2. **Verify.** Create one verifier when your server starts, with your app's Application (client) ID, and keep it: it
   caches Rante's keys. Its `verify` makes every check of
   [docs/events.md](../../docs/events.md#verifying-an-event) and returns the event (`id`, `type`, `tenantId`,
   `sequence`, `issuedAt`, `occurredAt`, `data`) or fails with an RFC 8935 code.

3. **Refuse with 400.** When `verify` fails, answer `400` with a JSON body:

   ```json
   {"err": "invalid_audience", "description": "The event is for another app."}
   ```

   `err` is the code the verifier gave: `invalid_request`, `invalid_key`, `authentication_failed`, `invalid_issuer` or
   `invalid_audience`. Keep `description` short and free of secrets: Rante keeps the start of your answer in the
   delivery log.

4. **Answer the challenge.** For `app.events.verify`, answer within 10 seconds with any `2xx` status and
   `{"challenge": "<the same value>"}` as JSON. Each SDK has a helper that builds this answer. Until your endpoint has
   answered a challenge, Rante sends it nothing else.

5. **Drop repeats.** Rante delivers at least once, so the same event can come again. Keep the `id` (the token's `jti`)
   of every event you have handled for at least 7 days, and answer `202` to a repeat without acting again. Record an
   `id` only once its event is handled or safely queued, so that a retry after a crash is not lost. A unique key on
   the `id` in your database does both at once.

6. **Answer 202.** Answer within 10 seconds. Do slow work after answering, from a queue. Answer `202` for types you do
   not handle too: Rante may add types.

7. **Mind the order.** A failed event is retried later and does not hold back newer ones, so an older event can
   arrive after a newer one. Keep the `sequence` of what you last applied for each installation, and ignore older
   state that comes later. See [Delivery](../../docs/events.md#delivery).

Never answer `410` unless the address will never take events again: Rante then turns your endpoint off.

## Trying it

Register the receiver's public `https://` address on your listing's **Events** tab in the Rante Portal. Saving it
sends the challenge; **Send test event** then sends `app.events.test`, and the delivery log shows every attempt with
your answer. Rante sends only to a public host name on port 443, never to `localhost` or an IP address.

To check a verifier you wrote yourself, run it against
[conformance/events.json](../../conformance/events.json), the cases every server SDK passes.
