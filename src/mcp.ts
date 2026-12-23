import { EmporiaApiService } from "@emporiaenergy/emporia-mcp/build/services/api.js";
import upstream from "@emporiaenergy/emporia-mcp/package.json";
import { registerEmporiaTools } from "@emporiaenergy/emporia-mcp/build/tools/emporia.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { EmporiaAuth } from "./emporia-auth";

/**
 * Stateless MCP endpoint. Every tool is a plain request and response, so each POST gets its own
 * server and no session has to survive between requests. OAuthProvider has already checked the token.
 */
export const mcpHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    // GET would open a stream for server-initiated messages, and DELETE would end a session.
    // This server has neither, and the MCP spec asks for 405 in that case.
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }

    const server = new McpServer({ name: "emporia-mcp", version: upstream.version });
    registerEmporiaTools(server, new EmporiaApiService(new EmporiaAuth(env)));

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    // Do not pass authInfo here. Upstream forwards authInfo.token to Emporia, and this
    // request's token is the Worker's own.
    return transport.handleRequest(request);
  },
};
