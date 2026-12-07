/**
 * Webhook signature check for Node (`customdomain-js/webhooks`).
 *
 * This file is the only place in the package that imports `node:crypto`. It is its own entry point and
 * `src/index.ts` never imports it, so the browser bundle and the `<script>` bundle stay free of it.
 *
 * The scheme is the one the CustomDomain™ API signs with:
 *
 *   - the signed text is `<timestamp>.<raw body>`, the timestamp being unix seconds as sent in the header;
 *   - the signature is `sha256=<hex of HMAC-SHA256 under the endpoint secret>`;
 *   - the delivery is stale when the timestamp is more than 300 seconds from now, in either direction;
 *   - while a signing secret is being rotated the signature header holds one value per secret, joined by a
 *     comma, the new secret first. A delivery is good when any value matches a secret you hold.
 *
 * Every delivery carries the same two values under three names. This helper reads the first set that is
 * complete: `CustomDomain-Signature` and `CustomDomain-Timestamp`, then `X-JE-Signature` and
 * `X-JE-Timestamp`, then `JustEasy-Signature-V3` and `JustEasy-Timestamp`.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** How far a delivery's timestamp may be from now, in seconds, before it is refused. The server's replay window. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

/** Why a delivery was refused. */
export type WebhookVerificationCode =
  | "missing_secret"
  | "missing_signature"
  | "malformed_timestamp"
  | "timestamp_outside_tolerance"
  | "malformed_signature"
  | "signature_mismatch";

/** Thrown by {@link verifyWebhook}. `code` says why; never trust a delivery that threw. */
export class WebhookVerificationError extends Error {
  readonly code: WebhookVerificationCode;
  constructor(code: WebhookVerificationCode, message: string) {
    super(message);
    this.name = "WebhookVerificationError";
    this.code = code;
  }
}

/** Which of the three header sets carried the signature. */
export type WebhookHeaderSet = "customdomain" | "x-je" | "justeasy-v3";

/** Request headers: a Node `req.headers` object, a plain object, or anything with `get(name)` such as `Headers`. */
export type WebhookHeaders =
  | Record<string, string | string[] | undefined>
  | { get(name: string): string | null };

export interface VerifyWebhookOptions {
  /**
   * The endpoint secret (`whsec_...`). Pass an array of the current secret and the one it replaces while a
   * rotation's overlap window is open; a delivery signed by either is accepted.
   */
  secret: string | readonly string[];
  /** The request headers. Names are matched without regard to case. */
  headers: WebhookHeaders;
  /**
   * The raw request body, byte for byte as it arrived. Do not pass a parsed and re-serialized object: any
   * change to the bytes changes the signature.
   */
  body: string | Uint8Array;
  /** Largest allowed distance of the timestamp from now, in seconds. Default 300. Must be above 0. */
  toleranceSeconds?: number;
  /** The clock, as a Date or epoch milliseconds. Default: now. For tests. */
  now?: Date | number;
}

export interface VerifiedWebhook {
  /** The signed timestamp, unix seconds. */
  timestamp: number;
  /** The `Event-Id` header, the id to dedupe on (delivery is at least once). Absent when the header is. */
  eventId?: string;
  /** Which header set carried the signature. */
  headerSet: WebhookHeaderSet;
  /** Position in `secret` of the secret that matched (0 for a single secret). */
  secretIndex: number;
}

interface HeaderSet {
  id: WebhookHeaderSet;
  signature: string;
  timestamp: string;
}

const HEADER_SETS: readonly HeaderSet[] = [
  { id: "customdomain", signature: "customdomain-signature", timestamp: "customdomain-timestamp" },
  { id: "x-je", signature: "x-je-signature", timestamp: "x-je-timestamp" },
  { id: "justeasy-v3", signature: "justeasy-signature-v3", timestamp: "justeasy-timestamp" },
];
const EVENT_ID_HEADERS = ["customdomain-event-id", "x-je-event-id"] as const;
const SIGNATURE_PREFIX = "sha256=";
const SIGNATURE_SEPARATOR = ",";

function readHeader(headers: WebhookHeaders, lowerName: string): string | undefined {
  let value: string | string[] | null | undefined;
  if (typeof (headers as { get?: unknown }).get === "function") {
    value = (headers as { get(name: string): string | null }).get(lowerName);
  } else {
    const bag = headers as Record<string, string | string[] | undefined>;
    for (const key of Object.keys(bag)) {
      if (key.toLowerCase() === lowerName) {
        value = bag[key];
        break;
      }
    }
  }
  if (Array.isArray(value)) value = value.join(SIGNATURE_SEPARATOR);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Checks one webhook delivery. Returns the verified details, or throws {@link WebhookVerificationError}.
 *
 * ```ts
 * import { verifyWebhook } from "customdomain-js/webhooks";
 *
 * app.post("/hooks/customdomain", express.raw({ type: "application/json" }), (req, res) => {
 *   try {
 *     const { eventId } = verifyWebhook({ secret: process.env.CD_WEBHOOK_SECRET!, headers: req.headers, body: req.body });
 *     // dedupe on eventId, then JSON.parse(req.body)
 *     res.sendStatus(204);
 *   } catch {
 *     res.sendStatus(400);
 *   }
 * });
 * ```
 */
export function verifyWebhook(options: VerifyWebhookOptions): VerifiedWebhook {
  const secrets = (typeof options.secret === "string" ? [options.secret] : [...options.secret]).filter(
    (s): s is string => typeof s === "string" && s !== "",
  );
  if (secrets.length === 0) {
    throw new WebhookVerificationError("missing_secret", "webhook: no signing secret was given");
  }
  const tolerance = options.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new RangeError("webhook: toleranceSeconds must be a number above 0");
  }

  // The first set with both of its headers wins; a half set is skipped.
  let chosen: { set: HeaderSet; signature: string; timestamp: string } | undefined;
  let sawSignature = false;
  for (const set of HEADER_SETS) {
    const signature = readHeader(options.headers, set.signature);
    const timestamp = readHeader(options.headers, set.timestamp);
    if (signature !== undefined) sawSignature = true;
    if (signature !== undefined && timestamp !== undefined) {
      chosen = { set, signature, timestamp };
      break;
    }
  }
  if (!chosen) {
    throw new WebhookVerificationError(
      sawSignature ? "malformed_timestamp" : "missing_signature",
      sawSignature ? "webhook: the timestamp header is missing" : "webhook: no signature header",
    );
  }

  // The timestamp is checked before any HMAC is spent.
  if (!/^[0-9]{1,15}$/.test(chosen.timestamp)) {
    throw new WebhookVerificationError("malformed_timestamp", "webhook: the timestamp header is not unix seconds");
  }
  const timestamp = Number(chosen.timestamp);
  const nowMs = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now());
  const skew = Math.abs(Math.floor(nowMs / 1000) - timestamp);
  if (skew > tolerance) {
    throw new WebhookVerificationError(
      "timestamp_outside_tolerance",
      "webhook: the timestamp is outside the allowed window",
    );
  }

  const presented: Buffer[] = [];
  for (const part of chosen.signature.split(SIGNATURE_SEPARATOR)) {
    const text = part.trim();
    if (!text.startsWith(SIGNATURE_PREFIX)) {
      throw new WebhookVerificationError("malformed_signature", "webhook: a signature is not sha256=<hex>");
    }
    const hex = text.slice(SIGNATURE_PREFIX.length);
    if (hex === "" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new WebhookVerificationError("malformed_signature", "webhook: a signature is not sha256=<hex>");
    }
    presented.push(Buffer.from(hex, "hex"));
  }

  const payload = Buffer.concat([
    Buffer.from(String(timestamp) + ".", "utf8"),
    typeof options.body === "string" ? Buffer.from(options.body, "utf8") : Buffer.from(options.body),
  ]);

  // Every pair is compared, with no early exit on a match, so the time taken does not say which secret matched.
  let matched = -1;
  secrets.forEach((secret, index) => {
    const expected = createHmac("sha256", secret).update(payload).digest();
    for (const got of presented) {
      if (got.length === expected.length && timingSafeEqual(got, expected) && matched < 0) matched = index;
    }
  });
  if (matched < 0) {
    throw new WebhookVerificationError("signature_mismatch", "webhook: the signature does not match");
  }

  let eventId: string | undefined;
  for (const name of EVENT_ID_HEADERS) {
    eventId = readHeader(options.headers, name);
    if (eventId !== undefined) break;
  }
  const out: VerifiedWebhook = { timestamp, headerSet: chosen.set.id, secretIndex: matched };
  if (eventId !== undefined) out.eventId = eventId;
  return out;
}

/**
 * {@link verifyWebhook} with its arguments in a row, for a receiver that already holds the four values:
 * the raw body, the request headers, the secret (or the current and the previous one during a rotation) and
 * the time window in seconds. It runs the same check and throws the same {@link WebhookVerificationError}.
 *
 * ```ts
 * verifySignature(req.body, req.headers, [newSecret, previousSecret]);
 * ```
 *
 * `now` is the clock, for tests; leave it out in a receiver.
 */
export function verifySignature(
  rawBody: string | Uint8Array,
  headers: WebhookHeaders,
  secret: string | readonly string[],
  toleranceSeconds?: number,
  now?: Date | number,
): VerifiedWebhook {
  const options: VerifyWebhookOptions = { secret, headers, body: rawBody };
  if (toleranceSeconds !== undefined) options.toleranceSeconds = toleranceSeconds;
  if (now !== undefined) options.now = now;
  return verifyWebhook(options);
}
