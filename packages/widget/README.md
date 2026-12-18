# The CustomDomain™ widget lives in the product repository

The hosted widget that `customdomain-js` opens is built and released from the CustomDomain™ product repository,
not from here. This folder used to hold an old copy of its source for a browser simulation; that copy fell months
behind the live widget and was removed in 0.7.0.

What this repository keeps of the widget is its message list: [`packages/sdk/protocol/protocol.json`](../sdk/protocol/protocol.json),
a pinned copy of the widget's postMessage protocol. The SDK tests read it, so every event the hosted widget sends
has a type, a callback and simulator coverage in `customdomain-js`. The product repository refuses to take an SDK
release whose copy is older than the widget's.

- Widget reference for integrators: [docs.customdomain.ai/docs/widget-sdk/reference](https://docs.customdomain.ai/docs/widget-sdk/reference)
- Test helper that plays the widget's events without a browser: `customdomain-js/testing` (see [the repository readme](../../README.md))
