import { COGNITO_CLIENT_ID, COGNITO_URL } from "@emporiaenergy/emporia-mcp/build/config.js";

/** Refresh this long before the token really expires. */
const EXPIRY_MARGIN_MS = 5 * 60_000;
/** After Emporia rejects a login, wait before retrying so tool calls can't lock the account. */
const FAILURE_COOLDOWN_MS = 60_000;

// Shared by all requests in an isolate. Only plain values belong here: Workers forbids one
// request from awaiting another's fetch, so an in-flight login promise must never be shared.
// That is also why upstream's CognitoAuthService is not reused.
let cached: { idToken: string; expiresAt: number } | undefined;
let failure: { message: string; retryAt: number } | undefined;

/** Signs in to Emporia with the account in the Worker's secrets. Create one per request. */
export class EmporiaAuth {
  private pending?: Promise<{ idToken: string }>;

  constructor(private readonly env: Env) {}

  getToken(): Promise<{ idToken: string }> {
    // Tools make parallel API calls; one login serves them all.
    this.pending ??= this.loadToken();
    return this.pending;
  }

  private async loadToken(): Promise<{ idToken: string }> {
    const now = Date.now();
    if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > now) return { idToken: cached.idToken };
    if (failure && failure.retryAt > now) throw new Error(failure.message);

    const response = await fetch(process.env.COGNITO_URL || COGNITO_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth",
      },
      body: JSON.stringify({
        AuthFlow: "USER_PASSWORD_AUTH",
        ClientId: COGNITO_CLIENT_ID,
        AuthParameters: { USERNAME: this.env.EMPORIA_ACCOUNT, PASSWORD: this.env.EMPORIA_PASSWORD },
      }),
    });

    const body = (await response.json().catch(() => ({}))) as {
      message?: string;
      ChallengeName?: string;
      AuthenticationResult?: { IdToken: string; ExpiresIn: number };
    };
    const result = body.AuthenticationResult;
    if (!response.ok || !result) {
      const reason = body.message ?? body.ChallengeName ?? "no token returned";
      const message = `Emporia login failed (${response.status}): ${reason}. Check the Worker's EMPORIA_ACCOUNT and EMPORIA_PASSWORD secrets.`;
      failure = { message, retryAt: now + FAILURE_COOLDOWN_MS };
      throw new Error(message);
    }

    failure = undefined;
    cached = { idToken: result.IdToken, expiresAt: now + result.ExpiresIn * 1000 };
    return { idToken: result.IdToken };
  }
}
