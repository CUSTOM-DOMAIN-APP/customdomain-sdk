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
 * verifyWebhook with its arguments in a row: the RAW body, the request headers, the secret (or the current and
 * the previous one while a signing secret is rotated) and optionally the time window in seconds. It runs the
 * same check and throws the same WebhookVerificationError. `now` is the clock, for tests.
 *
 *     verifySignature(rawBody, req.headers, [currentSecret, previousSecret]);
 */
export function verifySignature(
  rawBody: string | Uint8Array,
  headers: VerifyWebhookOptions["headers"],
  secret: string | readonly string[],
  toleranceSeconds?: number,
  now?: Date | number
): VerifiedWebhook {
  const options: VerifyWebhookOptions = { secret, headers, body: rawBody };
  if (toleranceSeconds !== undefined) options.toleranceSeconds = toleranceSeconds;
  if (now !== undefined) options.now = now;
  return verifyWebhook(options);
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
