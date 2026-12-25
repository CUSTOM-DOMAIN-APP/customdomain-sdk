// A TypeScript CommonJS module as an npm user writes it, compiled by test/nodenext-types.test.mjs with
// moduleResolution nodenext. It is never run. Each line needs a real type from the package: when a type
// is lost, the caught error stays unknown and this file stops compiling.
import { CustomDomain, CustomDomainError, ChallengeRequiredError, type ClientOptions } from "customdomain-js";
import { createSetupStore } from "customdomain-js/store";
import { simulateSetup } from "customdomain-js/testing";
import { verifyWebhook } from "customdomain-js/webhooks";

const options: ClientOptions = { timeoutMs: 1000 };

export async function check(): Promise<string> {
  try {
    new CustomDomain(options);
    return "ok";
  } catch (e) {
    if (e instanceof ChallengeRequiredError) return e.challenge?.value ?? "";
    if (e instanceof CustomDomainError) return `${e.code} ${e.status} ${e.message}`;
    throw e;
  }
}

export const phase: "idle" | "open" | "success" | "error" | "closed" = createSetupStore().getSnapshot().phase;
export const helpers = [simulateSetup, verifyWebhook];
