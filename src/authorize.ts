import { AuthorizationError, type ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { createHash, timingSafeEqual } from "node:crypto";

const MIN_PASSPHRASE_LENGTH = 20;

/** Everything outside /mcp and the OAuth protocol endpoints: the sign-in page at /authorize. */
export const authorizeHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== "/authorize") return text("Not found", 404);
    if ((env.ACCESS_PASSPHRASE ?? "").length < MIN_PASSPHRASE_LENGTH) {
      return text(`Set the ACCESS_PASSPHRASE secret to at least ${MIN_PASSPHRASE_LENGTH} characters.`, 500);
    }

    try {
      if (request.method === "GET") return await showPage(request, env);
      if (request.method === "POST") return await submit(request, env);
      return text("Method not allowed", 405);
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return error.redirectTo ? Response.redirect(error.redirectTo, 302) : text(error.description, 400);
      }
      throw error;
    }
  },
};

async function showPage(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(page(details, consent.handle), { headers: consent.headers });
}

async function submit(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");

  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const { success } = await env.LOGIN_LIMITER.limit({ key: ip });
  if (!success) return text("Too many attempts. Wait a minute, then go back and try again.", 429);

  // Checked before approveConsent, which uses up the handle: after a typo, Back still works.
  if (!samePassphrase(String(form.get("passphrase") ?? ""), env.ACCESS_PASSPHRASE)) {
    return text("Wrong passphrase. Go back and try again.", 403);
  }

  const approved = await oauth.approveConsent(request, handle);
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: "owner",
    metadata: {},
    scope: approved.request.scope,
    props: {},
  });
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

/** Hashing first gives timingSafeEqual the equal lengths it needs. */
function samePassphrase(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

function text(body: string, status: number): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** Client names and hosts are chosen by whoever registered the client, so escape them. */
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function page(details: ConsentDescription, handle: string): string {
  const name = escape(details.clientName);
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Authorize ${name}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 10vh auto; padding: 0 1rem; }
  input, button { font: inherit; padding: .5rem .75rem; box-sizing: border-box; }
  input { width: 100%; margin: .25rem 0 1rem; }
</style>
<h1>Allow ${name} to read your energy data?</h1>
<p>This app registered itself, so its name is not verified. Access will be sent to
<strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? "<p><strong>That is an app on your own computer.</strong> Continue only if you just started signing in from it.</p>" : ""}
<p>Enter this Worker's access passphrase, not your Emporia password.</p>
<form method="post" action="/authorize">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <label>Access passphrase
    <input type="password" name="passphrase" autocomplete="current-password" autofocus>
  </label>
  <button name="decision" value="approve">Allow</button>
  <button name="decision" value="deny">Deny</button>
</form>
</html>`;
}
