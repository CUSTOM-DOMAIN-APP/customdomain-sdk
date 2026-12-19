/**
 * Webhooks: verify a delivery and read it as a typed event.
 *
 * verifyWebhook is the check customdomain-js ships (customdomain-js/webhooks), so the browser SDK and
 * this package accept exactly the same deliveries. parseWebhook verifies first and then parses the body.
 */
import { verifyWebhook, type VerifyWebhookOptions, type VerifiedWebhook } from "customdomain-js/webhooks";
import type { WebhookEvents } from "./generated/operations.js";

/** One delivery's body, narrowed by its type field. */
export type WebhookEvent = { [T in keyof WebhookEvents]: WebhookEvents[T] & { type: T } }[keyof WebhookEvents];
/** Every event type the API sends. */
export type WebhookEventType = keyof WebhookEvents;

/** What parseWebhook returns: the parsed event and what verifyWebhook found. */
export interface ParsedWebhook {
  event: WebhookEvent;
  verified: VerifiedWebhook;
}

/**
 * Verify a delivery with verifyWebhook, then parse its body. Throws WebhookVerificationError when the
 * signature, the timestamp or the secret is wrong; never trust a delivery that threw. Pass the RAW body
 * (a string or Buffer as received), not a parsed and re-serialised object.
 *
 *     const { event } = parseWebhook({ secret: process.env.CUSTOMDOMAIN_WEBHOOK_SECRET!, headers: req.headers, body: rawBody });
 *     if (event.type === "connection.live") console.log(event.data);
 */
export function parseWebhook(options: VerifyWebhookOptions): ParsedWebhook {
  const verified = verifyWebhook(options);
  const raw = typeof options.body === "string" ? options.body : new TextDecoder().decode(options.body as Uint8Array);
  return { event: JSON.parse(raw) as WebhookEvent, verified };
}
