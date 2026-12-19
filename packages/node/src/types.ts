/**
 * Parameter and result types of each operation, read from the generated spec types.
 *
 * OperationParams<"createConnection"> is the object a method takes: path, query, headers and body, each
 * present only when the operation has it and required only when the spec requires it.
 * OperationResult<"createConnection"> is the parsed body of a 2xx answer (void for a 204, string for CSV
 * or NDJSON).
 */
import type { operations } from "./generated/schema.js";
import type { OPERATIONS } from "./generated/operations.js";

export type { operations, components, paths } from "./generated/schema.js";

/** Every operationId in the public spec that is a call to the API (the spec's webhooks section is left out). */
export type OperationId = keyof typeof OPERATIONS & keyof operations & string;

type Op<K extends OperationId> = operations[K];
type ParamsOf<K extends OperationId> = Op<K> extends { parameters: infer P } ? P : {};
type Slot<P, S extends string> = S extends keyof P ? P[S] : undefined;
type Field<Name extends string, T> = [Exclude<T, undefined>] extends [never]
  ? {}
  : undefined extends T
    ? { [k in Name]?: Exclude<T, undefined> }
    : { [k in Name]: T };

type RequestBodyOf<K extends OperationId> = "requestBody" extends keyof Op<K> ? Op<K>["requestBody" & keyof Op<K>] : undefined;
type BodyContent<B> = [Exclude<B, undefined>] extends [never]
  ? never
  : Exclude<B, undefined> extends { content: infer C }
    ? C[keyof C]
    : never;
type BodyField<K extends OperationId> = [BodyContent<RequestBodyOf<K>>] extends [never]
  ? {}
  : undefined extends RequestBodyOf<K>
    ? { body?: BodyContent<RequestBodyOf<K>> }
    : { body: BodyContent<RequestBodyOf<K>> };

/** The argument of the method for operation K. */
export type OperationParams<K extends OperationId> = Field<"path", Slot<ParamsOf<K>, "path">> &
  Field<"query", Slot<ParamsOf<K>, "query">> &
  Field<"headers", Slot<ParamsOf<K>, "header">> &
  BodyField<K>;

type Responses<K extends OperationId> = Op<K> extends { responses: infer R } ? R : {};
type SuccessStatus = 200 | 201 | 202 | 203 | 204 | 206;
type ContentOf<R> = R extends { content: infer C } ? ([keyof C] extends [never] ? void : C[keyof C]) : void;
type Success<K extends OperationId> = {
  [S in keyof Responses<K>]: S extends SuccessStatus ? ContentOf<Responses<K>[S]> : never;
}[keyof Responses<K>];

/** What the method for operation K resolves to. */
export type OperationResult<K extends OperationId> = [Success<K>] extends [never] ? unknown : Success<K>;
