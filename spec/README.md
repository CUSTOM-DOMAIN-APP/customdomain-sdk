# Pinned API spec

`openapi-v1.json` is a copy of the published CustomDomain™ public API contract (`/v1`), the document the API serves at
`https://api.customdomain.ai/v1/openapi.json`. CI reads it to check that every
HTTP call the SDK makes is an operation the API describes
(`scripts/check-spec-contract.mjs`, run by the `spec-contract` job in `ci.yml`); the widget's own calls are checked in
the product repository. It is a pinned copy
on purpose: the check needs no network access and never depends on another repository.

## Refreshing it

When the API gains or renames a route the SDK now calls, save the current published spec, regenerate the
`@customdomain/node` methods from it and run the checks:

```sh
node scripts/gen-node.mjs --refresh
pnpm check:spec
```

Review the diff like any other change. The spec is additive-only within `/v1`, so a refresh should
only add operations; a removed operation the SDK still calls fails the check, which is the point.

To check against the live spec instead of the pinned copy:

```sh
curl -s https://api.customdomain.ai/v1/openapi.json -o /tmp/openapi.json
node scripts/check-spec-contract.mjs --spec /tmp/openapi.json
```

## Calls the spec does not list

`NOT_IN_PUBLIC_SPEC` in the script names the few routes the widget calls that the public spec
leaves out (today only the funnel beacon `POST /v1/telemetry:connect`), each with a reason. An entry
the spec starts listing, or the code stops calling, fails the check so the list cannot go stale.
