// Generates web/public/staticwebapp.config.json and web/public/auth-providers.json.
//
// Prebuilt mode (default): GitHub + Microsoft Entra ID (SWA managed providers, no secrets needed).
// Custom mode: enabled automatically when any SNS client id below is present in the environment
// (azd env values are exported to hooks). SWA custom auth disables all prebuilt providers, so in
// custom mode GitHub / Entra ID must also be registered (GITHUB_CLIENT_ID, AAD_CLIENT_ID).
// Only setting *names* are written here; secret values live in SWA application settings.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MICROSOFT_TENANT_ID = '72f988bf-86f1-41af-91ab-2d7cd011db47';

const PROVIDERS = [
  {
    id: 'aad',
    label: 'Microsoft（@microsoft.com）',
    env: 'AAD_CLIENT_ID',
    config: () => ({
      azureActiveDirectory: {
        registration: {
          openIdIssuer: `https://login.microsoftonline.com/${MICROSOFT_TENANT_ID}/v2.0`,
          clientIdSettingName: 'AAD_CLIENT_ID',
          clientSecretSettingName: 'AAD_CLIENT_SECRET',
        },
      },
    }),
  },
  {
    id: 'github',
    label: 'GitHub',
    env: 'GITHUB_CLIENT_ID',
    config: () => ({
      github: { registration: { clientIdSettingName: 'GITHUB_CLIENT_ID', clientSecretSettingName: 'GITHUB_CLIENT_SECRET' } },
    }),
  },
  {
    id: 'google',
    label: 'Google',
    env: 'GOOGLE_CLIENT_ID',
    sns: true,
    config: () => ({
      google: { registration: { clientIdSettingName: 'GOOGLE_CLIENT_ID', clientSecretSettingName: 'GOOGLE_CLIENT_SECRET' } },
    }),
  },
  {
    id: 'apple',
    label: 'Apple',
    env: 'APPLE_CLIENT_ID',
    sns: true,
    config: () => ({
      apple: { registration: { clientIdSettingName: 'APPLE_CLIENT_ID', clientSecretSettingName: 'APPLE_CLIENT_SECRET' } },
    }),
  },
  {
    id: 'line',
    label: 'LINE',
    env: 'LINE_CLIENT_ID',
    sns: true,
    oidc: true,
    config: () => ({
      line: {
        registration: {
          clientIdSettingName: 'LINE_CLIENT_ID',
          clientCredential: { clientSecretSettingName: 'LINE_CLIENT_SECRET' },
          openIdConnectConfiguration: {
            wellKnownOpenIdConfiguration: 'https://access.line.me/.well-known/openid-configuration',
          },
        },
        login: { nameClaimType: 'name', scopes: ['openid', 'profile'] },
      },
    }),
  },
  {
    id: 'twitter',
    label: 'X（Twitter）',
    env: 'TWITTER_CONSUMER_KEY',
    sns: true,
    config: () => ({
      twitter: {
        registration: { consumerKeySettingName: 'TWITTER_CONSUMER_KEY', consumerSecretSettingName: 'TWITTER_CONSUMER_SECRET' },
      },
    }),
  },
  {
    id: 'facebook',
    label: 'Facebook',
    env: 'FACEBOOK_APP_ID',
    sns: true,
    config: () => ({
      facebook: { registration: { appIdSettingName: 'FACEBOOK_APP_ID', appSecretSettingName: 'FACEBOOK_APP_SECRET' } },
    }),
  },
];

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  'upgrade-insecure-requests',
].join('; ');

/** Pure function so it can be unit tested. */
export function buildConfig(env) {
  const has = (k) => typeof env[k] === 'string' && env[k].trim() !== '';
  const custom = PROVIDERS.some((p) => p.sns && has(p.env));
  const enabled = custom ? PROVIDERS.filter((p) => has(p.env)) : PROVIDERS.filter((p) => p.id === 'aad' || p.id === 'github');

  const config = {
    routes: [
      { route: '/api/*', allowedRoles: ['authenticated'] },
      // Registration endpoints are not used: sign-in itself is the registration.
      { route: '/.auth/register/*', statusCode: 404 },
      { route: '/index.html', headers: { 'Cache-Control': 'no-store' } },
    ],
    navigationFallback: {
      rewrite: '/index.html',
      exclude: ['/assets/*', '/models/*', '/api/*', '/.auth/*', '/*.{svg,png,json,webmanifest,ico,txt}'],
    },
    globalHeaders: {
      'Content-Security-Policy': CSP,
      'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
    mimeTypes: { '.webmanifest': 'application/manifest+json' },
  };

  if (custom) {
    const identityProviders = {};
    const oidc = {};
    for (const p of enabled) Object.assign(p.oidc ? oidc : identityProviders, p.config());
    if (Object.keys(oidc).length) identityProviders.customOpenIdConnectProviders = oidc;
    config.auth = { identityProviders };
  }

  const providers = enabled.map((p) => ({ id: p.id, label: p.label }));
  const warnings = [];
  if (custom && !has('AAD_CLIENT_ID')) warnings.push('custom auth: AAD_CLIENT_ID not set -> @microsoft.com sign-in disabled');
  if (custom && !has('GITHUB_CLIENT_ID')) warnings.push('custom auth: GITHUB_CLIENT_ID not set -> GitHub sign-in disabled');
  return { mode: custom ? 'custom' : 'prebuilt', config, providers, warnings };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
  const { mode, config, providers, warnings } = buildConfig(process.env);
  writeFileSync(join(pub, 'staticwebapp.config.json'), JSON.stringify(config, null, 2) + '\n');
  writeFileSync(join(pub, 'auth-providers.json'), JSON.stringify({ mode, providers }, null, 2) + '\n');
  for (const w of warnings) console.warn(`[gen-swa-config] WARNING ${w}`);
  console.log(`[gen-swa-config] auth mode=${mode} providers=${providers.map((p) => p.id).join(',')}`);
}
