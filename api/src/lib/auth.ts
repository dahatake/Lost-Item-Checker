export interface ClientPrincipal {
  identityProvider: string;
  userId: string;
  userDetails: string;
  userRoles: string[];
}

export interface AuthPolicy {
  /** Email domains allowed for Microsoft Entra ID sign-in (e.g. microsoft.com). */
  aadDomains: string[];
  /** Social identity providers allowed for anyone (SWA provider names). */
  socialProviders: string[];
}

export type AuthResult =
  | { ok: true; principal: ClientPrincipal }
  | { ok: false; status: 401 | 403; reason: string };

export function policyFromEnv(env: NodeJS.ProcessEnv = process.env): AuthPolicy {
  const list = (v: string | undefined, d: string) =>
    (v ?? d)
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  return {
    aadDomains: list(env.ALLOWED_AAD_DOMAINS, 'microsoft.com'),
    socialProviders: list(env.ALLOWED_SOCIAL_PROVIDERS, 'github,google,apple,twitter,facebook,line'),
  };
}

export function parsePrincipal(header: string | null | undefined): ClientPrincipal | null {
  if (!header) return null;
  try {
    const json = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    if (!json || typeof json.userId !== 'string' || !json.userId || typeof json.identityProvider !== 'string') {
      return null;
    }
    return {
      identityProvider: json.identityProvider.toLowerCase(),
      userId: json.userId,
      userDetails: typeof json.userDetails === 'string' ? json.userDetails : '',
      userRoles: Array.isArray(json.userRoles) ? json.userRoles : [],
    };
  } catch {
    return null;
  }
}

/**
 * Decide whether a signed-in principal may use the app.
 * - Social providers (GitHub, Google, Apple, X, Facebook, LINE) are open to anyone.
 * - Microsoft Entra ID ("aad") is limited to corporate accounts whose sign-in name ends with an allowed domain.
 */
export function authorize(principal: ClientPrincipal | null, policy: AuthPolicy): AuthResult {
  if (!principal || !principal.userRoles.includes('authenticated')) {
    return { ok: false, status: 401, reason: 'not_signed_in' };
  }
  const provider = principal.identityProvider;
  if (provider === 'aad') {
    const email = principal.userDetails.trim().toLowerCase();
    const at = email.lastIndexOf('@');
    const domain = at > 0 ? email.slice(at + 1) : '';
    if (domain && policy.aadDomains.includes(domain)) return { ok: true, principal };
    return { ok: false, status: 403, reason: 'aad_domain_not_allowed' };
  }
  if (policy.socialProviders.includes(provider)) return { ok: true, principal };
  return { ok: false, status: 403, reason: 'provider_not_allowed' };
}

/** Partition key: provider-qualified so the same id from two providers can never collide. */
export function ownerKey(p: ClientPrincipal): string {
  return `${p.identityProvider}:${p.userId}`;
}
