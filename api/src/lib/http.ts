import { HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { authorize, ClientPrincipal, ownerKey, parsePrincipal, policyFromEnv } from './auth';

const policy = policyFromEnv();

export const json = (status: number, body: unknown): HttpResponseInit => ({
  status,
  jsonBody: body,
  headers: { 'Cache-Control': 'no-store' },
});

export const err = (status: number, code: string) => json(status, { error: code });

export interface Ctx {
  principal: ClientPrincipal;
  owner: string;
  req: HttpRequest;
  context: InvocationContext;
}

/** Wraps a handler with authentication/authorization. Never logs request bodies. */
export function secured(handler: (c: Ctx) => Promise<HttpResponseInit>) {
  return async (req: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    const result = authorize(parsePrincipal(req.headers.get('x-ms-client-principal')), policy);
    if (!result.ok) return err(result.status, result.reason);
    try {
      return await handler({ principal: result.principal, owner: ownerKey(result.principal), req, context });
    } catch (e: unknown) {
      const status = (e as { statusCode?: number })?.statusCode;
      const code = status ?? (e as { code?: number | string })?.code;
      if (code === 404) return err(404, 'not_found');
      if (code === 409) return err(409, 'conflict');
      if (code === 412) return err(409, 'conflict');
      context.error(`unhandled error in ${context.functionName}: ${(e as Error)?.name ?? 'Error'} ${String(code ?? '')}`);
      return err(500, 'internal_error');
    }
  };
}

export async function readJson<T = Record<string, unknown>>(req: HttpRequest): Promise<T | null> {
  try {
    const body = await req.json();
    return body && typeof body === 'object' ? (body as T) : null;
  } catch {
    return null;
  }
}
