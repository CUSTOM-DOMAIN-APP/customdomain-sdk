// A TypeScript CommonJS module as an npm user writes it, compiled by test/nodenext-types.test.mjs with
// moduleResolution nodenext. It is never run. When a type is lost, this file stops compiling.
import { CustomDomain, CustomDomainError, OPERATIONS, type OperationResult } from "@customdomain/node";

export async function check(client: CustomDomain): Promise<string> {
  try {
    const page: OperationResult<"listConnections"> = await client.listConnections();
    return JSON.stringify(page);
  } catch (e) {
    if (e instanceof CustomDomainError) return `${e.code} ${e.status} ${e.requestId}`;
    throw e;
  }
}

// @ts-expect-error the operation list has a type; if it became any, this line would be accepted
export const wrong: number = OPERATIONS;
