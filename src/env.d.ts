/** Added at runtime by OAuthProvider, so `wrangler types` does not know about it. */
interface Env {
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
}
