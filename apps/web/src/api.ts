import { PublicClientApplication, type AccountInfo } from '@azure/msal-browser';

export interface ApiClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown, idempotencyKey?: string): Promise<T>;
  download(path: string, filename: string): Promise<void>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

type TokenSource = () => Promise<string | undefined>;

const env = import.meta.env;
export const TEAM_ID: string = env.VITE_TEAM_ID ?? 'phoenix';
export const inTeams =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('inTeams') === 'true';

/** Teams tab: Teams SSO token. Browser: MSAL when configured. Local development: no token (dev API auth). */
export function defaultTokenSource(): TokenSource {
  if (inTeams) {
    return async () => {
      const teams = await import('@microsoft/teams-js');
      await teams.app.initialize();
      return teams.authentication.getAuthToken();
    };
  }
  if (env.VITE_ENTRA_CLIENT_ID && env.VITE_API_SCOPE) {
    const msal = new PublicClientApplication({
      auth: {
        clientId: env.VITE_ENTRA_CLIENT_ID,
        authority: `https://login.microsoftonline.com/${env.VITE_ENTRA_TENANT_ID ?? 'organizations'}`
      },
      cache: { cacheLocation: 'sessionStorage' }
    });
    const ready = msal.initialize();
    return async () => {
      await ready;
      const scopes = [env.VITE_API_SCOPE as string];
      let account: AccountInfo | null = msal.getActiveAccount() ?? msal.getAllAccounts()[0] ?? null;
      if (!account) account = (await msal.loginPopup({ scopes })).account;
      msal.setActiveAccount(account);
      try {
        return (await msal.acquireTokenSilent({ scopes, account })).accessToken;
      } catch {
        return (await msal.acquireTokenPopup({ scopes })).accessToken;
      }
    };
  }
  return async () => undefined;
}

/** Entra (or Teams SSO) supplies identity in production; local development identifies the caller with dev headers. */
export const usesEntra = inTeams || Boolean(env.VITE_ENTRA_CLIENT_ID && env.VITE_API_SCOPE);

export function createApiClient(
  baseUrl = env.VITE_API_URL ?? '',
  token: TokenSource = defaultTokenSource(),
  fetchImpl: typeof fetch = (...args) => fetch(...args),
  extraHeaders: () => Record<string, string> = () => ({})
): ApiClient {
  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    const bearer = await token();
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...extraHeaders(),
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(init.headers as Record<string, string>)
      }
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      throw new ApiError(response.status, body.message ?? `Request failed (${response.status}).`);
    }
    return response;
  }
  return {
    get: async <T>(path: string) => (await call(path)).json() as Promise<T>,
    post: async <T>(path: string, body: unknown, idempotencyKey?: string) =>
      (
        await call(path, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}
        })
      ).json() as Promise<T>,
    download: async (path: string, filename: string) => {
      const blob = await (await call(path)).blob();
      const url = URL.createObjectURL(blob);
      const link = Object.assign(document.createElement('a'), { href: url, download: filename });
      link.click();
      URL.revokeObjectURL(url);
    }
  };
}
