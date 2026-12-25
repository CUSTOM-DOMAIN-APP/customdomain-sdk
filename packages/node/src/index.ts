/**
 * @customdomain/node: the CustomDomain™ server SDK.
 *
 * A typed method for every public API operation (generated from the published spec), retries with
 * backoff that honour Retry-After, an Idempotency-Key header on every POST, a pinned API date, typed errors
 * that carry the request id, and the webhook signature check.
 */
export { CustomDomain, type RawRequest, type PageItem, type TokenRequest, type CreatedToken } from "./client.js";
export { CustomDomain as default } from "./client.js";
export {
  VERSION,
  API_VERSION,
  DEFAULT_BASE_URL,
  CustomDomainError,
  BadRequestError,
  AuthenticationError,
  PaymentRequiredError,
  PermissionDeniedError,
  NotFoundError,
  ConflictError,
  GoneError,
  UnprocessableEntityError,
  ChallengeRequiredError,
  RateLimitError,
  InternalServerError,
  ConnectionError,
  TimeoutError,
  errorFromResponse,
  parseRetryAfter,
  newIdempotencyKey,
  type CustomDomainAPIError,
  type ErrorCode,
  type Challenge,
  type ClientOptions,
  type RequestOptions,
} from "./core.js";
export { OPERATIONS, SPEC_SHA256, SPEC_VERSION, type OperationSpec } from "./generated/operations.js";
export type { OperationId, OperationParams, OperationResult, operations, components, paths } from "./types.js";

// The webhook check is the one customdomain-js ships, so both packages verify the same way.
export { parseWebhook, verifySignature, type ParsedWebhook, type WebhookEvent, type WebhookEventType } from "./webhooks.js";
export { WEBHOOK_EVENT_TYPES, type WebhookEvents } from "./generated/operations.js";
export {
  verifyWebhook,
  WebhookVerificationError,
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  type VerifyWebhookOptions,
  type VerifiedWebhook,
  type WebhookVerificationCode,
  type WebhookHeaderSet,
  type WebhookHeaders,
} from "customdomain-js/webhooks";
