// The upstream package ships JavaScript without type declarations.
// These cover only the parts this Worker imports.
declare module "@emporiaenergy/emporia-mcp/build/config.js" {
  export const COGNITO_URL: string;
  export const COGNITO_CLIENT_ID: string;
}

declare module "@emporiaenergy/emporia-mcp/build/services/api.js" {
  export class EmporiaApiService {
    constructor(auth: { getToken(): Promise<{ idToken: string }> });
  }
}

declare module "@emporiaenergy/emporia-mcp/build/tools/emporia.js" {
  import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
  import type { EmporiaApiService } from "@emporiaenergy/emporia-mcp/build/services/api.js";
  export function registerEmporiaTools(server: McpServer, api: EmporiaApiService): void;
}
