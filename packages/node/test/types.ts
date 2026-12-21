// Compile time checks of the generated types: run by "pnpm typecheck" (tsc -p test/tsconfig.json).
// Each @ts-expect-error line must fail to compile; if the types loosen, tsc reports an unused directive.
import { CustomDomain, type OperationParams, type OperationResult, type WebhookEvent, type CustomDomainAPIError } from "../src/index.js";

declare const cd: CustomDomain;

async function checks() {
  // A required body and its required field.
  await cd.createApplication({ body: { name: "Acme" } });
  // @ts-expect-error name is required
  await cd.createApplication({ body: {} });
  // @ts-expect-error the body is required
  await cd.createApplication({});

  // A required path parameter.
  await cd.getConnection({ path: { id: "con_1" } });
  // @ts-expect-error id is required
  await cd.getConnection({ path: {} });

  // Optional params may be left out entirely.
  const providers = await cd.listProviders();
  const n: number = providers.count;
  // @ts-expect-error count is a number
  const s: string = providers.count;

  // A typed result.
  const conns: OperationResult<"listConnections"> = await cd.listConnections({ query: { limit: 10 } });
  const firstDomain: string | undefined = conns.connections[0]?.domain;
  // @ts-expect-error limit is a number
  await cd.listConnections({ query: { limit: "ten" } });

  // The server helpers.
  const minted = await cd.mintToken({ application_id: "app_1", domain: "shop.example.com" });
  const jwt: string = minted.token;
  // @ts-expect-error application_id is required
  await cd.mintToken({ domain: "shop.example.com" });
  for await (const c of cd.listAllConnections({ status: "live" })) {
    const d: string | undefined = c.domain;
  }

  // A 204 resolves void.
  const gone: void = await cd.deleteApplication({ path: { id: "app_1" } });

  // Paged items are typed.
  for await (const c of cd.paginate("listConnections")) {
    const d: string = c.domain;
  }

  // Webhook events narrow by type.
  const e = {} as WebhookEvent;
  if (e.type === "connection.live") {
    const t: "connection.live" = e.type;
  }

  // The error union covers the base class.
  const err = {} as CustomDomainAPIError;
  const code: string = err.code;

  type P = OperationParams<"createWidgetToken">;
  return [n, s, firstDomain, gone, code] as unknown as P;
}
void checks;
