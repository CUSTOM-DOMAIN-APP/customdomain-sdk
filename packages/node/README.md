# @customdomain/node

The CustomDomain™ server SDK for Node. A typed method for every public API operation (generated from the
published OpenAPI spec), retries with backoff that honour `Retry-After`, an `Idempotency-Key` header on every POST, a
pinned API date, typed errors that carry the request id, and webhook signature checks.

Use it on your server. It holds your secret API key, so it refuses to run in a browser unless you opt in. The
browser side is [`customdomain-js`](../sdk/README.md), which opens the widget with a token this package mints.

Version 0.1.0. Node 18 or newer. See [CHANGELOG.md](../../CHANGELOG.md) for what changed.

## Install

```sh
npm install @customdomain/node
```

## Quick start

```ts
import CustomDomain from "@customdomain/node";

// apiKey defaults to the CUSTOMDOMAIN_API_KEY environment variable.
const cd = new CustomDomain({ apiKey: process.env.CUSTOMDOMAIN_API_KEY });

const apps = await cd.listApplications({ query: { limit: 10 } });
```

Every operation in the spec is a method named by its `operationId`, taking `{ path, query, body }` and an
optional second argument of per call options (`timeoutMs`, `maxRetries`, `signal`, `idempotencyKey`,
`apiKey`, `headers`). `cd.call("operationId", params)` is the same call by name, and `cd.request({ method, path })`
reaches a route the spec does not list yet.

Client options: `apiKey`, `baseURL` (`CUSTOMDOMAIN_BASE_URL`), `apiVersion`, `timeoutMs` (60000 per attempt),
`maxRetries` (2), `maxRetryWaitMs`, `defaultHeaders`, `fetch`. `cd.withOptions({ ... })` gives a copy with some
changed.

## Mint a widget token

```ts
const { token } = await cd.mintToken({
  application_id: app.id,
  domain: "shop.example.com",
  end_user_ref: user.id,
});
// Hand `token` to the browser, where customdomain-js opens the widget with it.
```

Authenticate with an API key (the client's, or `apiKey` in the per call options) or with the application's
`client_secret` in the request, and not both. With a `client_secret` no Authorization header is sent. A bad
combination throws a `TypeError` before anything goes over the network.

## List everything

```ts
for await (const c of cd.listAllConnections({ status: "live" })) console.log(c.domain);

// Any list operation that takes a cursor:
for await (const app of cd.paginate("listApplications", { query: { limit: 100 } })) console.log(app.id);
```

`limit` is the page size, not a cap: `break` when you have enough. If the API ever hands back a cursor it has
already given, the walk stops with a `CustomDomainError` whose `code` is `cursor_loop`.

## Retries and idempotency

A network failure, a timeout, a 408, a 429 or a 5xx is retried, waiting for `Retry-After` when the API sends it
(and throwing instead if the wait is longer than `maxRetryWaitMs`). Up to `maxRetries` retries (default 2)
follow the first attempt, so a call can reach the API up to three times.

Every POST carries an `Idempotency-Key` header, generated for you and sent unchanged on each retry. The key makes
a retry safe only where both of these hold: the workspace has idempotency switched on, and the operation uses the
header. Then a repeat with the same body answers the first result. Where idempotency is not switched on the API
ignores the header, so a retry is not made safe by it and the write can run more than once. The published API
description lists the header on only a few POST operations (for example `applyConnection`, `createWebhook` and
`purchaseDomain`), not on every one. Pass `{ idempotencyKey }` to use your own key, such as an order id, so that
a repeat from your side sends the same key; that helps under the same two conditions and not otherwise.

For a write that must not run twice, pass `maxRetries: 0` (on the client or on that one call) and decide yourself
what to do after a timeout or a network failure, for example by reading the state back before you send it again.

## Errors

Every failure is a `CustomDomainError` (`status`, `code`, `requestId`, `details`, `body`, `retryAfterMs`), with
subclasses you can test with `instanceof`: `BadRequestError`, `AuthenticationError`, `PaymentRequiredError`,
`PermissionDeniedError`, `NotFoundError`, `ConflictError`, `GoneError`, `UnprocessableEntityError`,
`ChallengeRequiredError` (carries the proof of work challenge), `RateLimitError`, `InternalServerError`,
`ConnectionError` and `TimeoutError`. Quote `requestId` to support.

## Webhooks

Deliveries are signed. Verify the RAW body, exactly as received, before you trust it.

```ts
import { verifySignature, parseWebhook } from "@customdomain/node";

// Throws WebhookVerificationError when the signature, the timestamp or the secret is wrong.
// Pass [current, previous] while you rotate the signing secret.
verifySignature(rawBody, req.headers, [process.env.WEBHOOK_SECRET!, process.env.WEBHOOK_SECRET_PREVIOUS!]);

// Or verify and read the typed event in one step:
const { event } = parseWebhook({ secret: process.env.WEBHOOK_SECRET!, headers: req.headers, body: rawBody });
if (event.type === "connection.live") console.log(event.data);
```

Deliveries older than 300 seconds, in either direction, are refused. The check is the one `customdomain-js/webhooks`
ships, so both packages accept exactly the same deliveries.

## Develop

```sh
pnpm install
pnpm --filter @customdomain/node build
pnpm --filter @customdomain/node test
pnpm --filter @customdomain/node generate   # rebuild src/generated from spec/openapi-v1.json
pnpm check:spec
```

The typed client in `src/generated/` is produced by `scripts/gen-node.mjs` from the pinned spec, and a test fails
if it is out of date. This package is released from this repository by `.github/workflows/release.yml`, with npm
provenance; a manual run of that workflow is a dry run unless you turn the dry run off.

Apache-2.0.
