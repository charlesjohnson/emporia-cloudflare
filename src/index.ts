import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { authorizeHandler } from "./authorize";
import { mcpHandler } from "./mcp";

const DAY = 24 * 60 * 60;

/** Tokens are bound to the server's public URL, which is only known once a request arrives. */
function createProvider(origin: string) {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: mcpHandler,
    defaultHandler: authorizeHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    // Stay connected while in use; sign in again after 90 idle days.
    refreshTokenTTL: 90 * DAY,
    refreshTokenIdleTTL: 90 * DAY,
    clientRegistrationTTL: undefined,
    resourceMetadata: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      resource_name: "Emporia Energy",
    },
  });
}

export default {
  fetch(request, env, ctx) {
    return createProvider(new URL(request.url).origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
