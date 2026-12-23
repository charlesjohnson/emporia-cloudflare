// Runs the real Worker in workerd against fake Emporia servers, and walks through it the way an
// MCP client does: discover, register, authorize, exchange the code, call tools.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const PASSPHRASE = "correct-horse-battery-staple";
const REDIRECT_URI = "https://client.example/callback";
const ORIGIN = "http://localhost:8799";
const upstreamVersion = JSON.parse(
  await readFile(new URL("../node_modules/@emporiaenergy/emporia-mcp/package.json", import.meta.url), "utf8"),
).version;

const calls = [];
let emporia, worker, scratch;
let workerLog = "";

before(async () => {
  emporia = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://emporia");
    calls.push({ path: url.pathname, authorization: req.headers.authorization, body });
    const reply = {
      "/cognito": { AuthenticationResult: { AccessToken: "a", IdToken: "emporia-id-token", ExpiresIn: 3600 } },
      "/v1/customers": { customer_gid: 1, email: "owner@example.com" },
      "/v1/customers/devices": { devices: [{ device_id: "F123", device_type: "MONITOR", display_name: "Panel" }] },
    }[url.pathname];
    res.writeHead(reply ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(reply ?? { message: "not found" }));
  });
  await new Promise((resolve) => emporia.listen(0, "127.0.0.1", resolve));
  const fake = `http://127.0.0.1:${emporia.address().port}`;

  scratch = await mkdtemp(join(tmpdir(), "emporia-worker-"));
  const envFile = join(scratch, "env");
  await writeFile(
    envFile,
    [`EMPORIA_ACCOUNT=owner@example.com`, `EMPORIA_PASSWORD=pw`, `ACCESS_PASSPHRASE=${PASSPHRASE}`].join("\n"),
  );
  // Without the proxy variables, so workerd reaches the fake servers directly.
  const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  for (const name of Object.keys(env)) if (/^https?_proxy$/i.test(name)) delete env[name];
  worker = spawn(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js", "dev", "--port", "8799", "--persist-to", scratch, "--env-file", envFile,
      "--var", `COGNITO_URL:${fake}/cognito`, "--var", `EMPORIA_API_ORIGIN:${fake}`,
    ],
    { cwd: new URL("..", import.meta.url), env, stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [worker.stdout, worker.stderr]) stream.on("data", (chunk) => (workerLog += chunk));

  // On a build error, such as a file upstream has moved, wrangler waits for a fix instead of exiting.
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && worker.exitCode === null && !/Build failed|Could not resolve/.test(workerLog)) {
    if (await fetch(ORIGIN, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Worker did not start:\n${workerLog}`);
});

after(async () => {
  if (worker && worker.exitCode === null) {
    const exited = new Promise((resolve) => worker.once("exit", resolve));
    worker.kill();
    await exited;
  }
  emporia?.close();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

/** Registers a client and opens the sign-in page. */
async function openSignIn() {
  const registration = await fetch(`${ORIGIN}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "<script>Evil</script>",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
    }),
  });
  assert.equal(registration.status, 201);
  const { client_id } = await registration.json();

  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT_URI,
    state: "xyz",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const page = await fetch(`${ORIGIN}/authorize?${query}`);
  const html = await page.text();
  assert.equal(page.status, 200, html);
  const cookie = page.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const handle = html.match(/name="handle" value="([^"]+)"/)[1];

  const submit = (fields) =>
    fetch(`${ORIGIN}/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { Cookie: cookie },
      body: new URLSearchParams({ handle, ...fields }),
    });
  return { client_id, verifier, html, submit };
}

async function getAccessToken() {
  const { client_id, verifier, submit } = await openSignIn();
  const approved = await submit({ decision: "approve", passphrase: PASSPHRASE });
  assert.equal(approved.status, 302);
  const location = new URL(approved.headers.get("Location"));
  assert.equal(location.origin + location.pathname, REDIRECT_URI);
  assert.equal(location.searchParams.get("state"), "xyz");

  const response = await fetch(`${ORIGIN}/oauth/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: location.searchParams.get("code"),
      client_id,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  });
  const tokens = await response.json();
  assert.equal(response.status, 200, JSON.stringify(tokens));
  assert.ok(tokens.refresh_token);
  return tokens.access_token;
}

/** What the installed upstream package registers, without the Worker around it. */
async function upstreamTools() {
  process.env.MCP_SERVER_MODE = "remote"; // keeps upstream's logger off the disk
  const { registerEmporiaTools } = await import("@emporiaenergy/emporia-mcp/build/tools/emporia.js");
  const server = new McpServer({ name: "upstream", version: "0" });
  registerEmporiaTools(server, {});
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const { tools } = await client.listTools();
  await client.close();
  return JSON.parse(JSON.stringify(tools)); // drops undefined fields, as HTTP does
}

test("rejects requests without a token and points to the OAuth metadata", async () => {
  for (const headers of [{}, { Authorization: "Bearer made-up" }]) {
    const response = await fetch(`${ORIGIN}/mcp`, { method: "POST", headers });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("WWW-Authenticate"), /resource_metadata=/);
  }
  const metadata = await (await fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal(metadata.resource, `${ORIGIN}/mcp`);
});

test("sign-in page escapes client names, and needs the passphrase", async () => {
  const { html, submit } = await openSignIn();
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("client.example"));

  const wrong = await submit({ decision: "approve", passphrase: "nope" });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.headers.get("Location"), null);

  const denied = await submit({ decision: "deny" });
  assert.match(denied.headers.get("Location"), /error=access_denied/);
});

test("serves upstream's tools unchanged and returns Emporia data", async () => {
  const token = await getAccessToken();
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  assert.equal(client.getServerVersion().version, upstreamVersion);

  const { tools } = await client.listTools();
  assert.ok(tools.length > 0);
  assert.deepEqual(tools, await upstreamTools());

  // Two requests at once, then a third: all must succeed, and the login must be reused.
  const results = await Promise.all([1, 2].map(() => client.callTool({ name: "listDevices", arguments: {} })));
  const loginsSoFar = calls.filter((c) => c.path === "/cognito").length;
  results.push(await client.callTool({ name: "listDevices", arguments: {} }));
  for (const result of results) {
    assert.ok(!result.isError, result.content[0].text);
    const { tool_result_data } = JSON.parse(result.content[0].text);
    assert.equal(tool_result_data.devices[0].device_id, "F123");
    assert.match(tool_result_data.customer, /owner@example\.com/);
  }
  assert.equal(calls.filter((c) => c.path === "/cognito").length, loginsSoFar);

  const login = JSON.parse(calls.find((c) => c.path === "/cognito").body);
  assert.deepEqual(login.AuthParameters, { USERNAME: "owner@example.com", PASSWORD: "pw" });

  // Emporia must see its own token, never the Worker's.
  for (const call of calls.filter((c) => c.path.startsWith("/v1/"))) {
    assert.equal(call.authorization, "emporia-id-token");
  }

  // Emporia errors come back as tool errors, not crashes.
  const failed = await client.callTool({ name: "listSites", arguments: {} });
  assert.ok(failed.isError);
  assert.match(failed.content[0].text, /404/);
  await client.close();
});
