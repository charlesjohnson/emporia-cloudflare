# emporia-cloudflare

Runs [Emporia Energy's MCP server](https://github.com/emporiaenergy/emporia-mcp) on a Cloudflare Worker, for one Emporia account.

Emporia also hosts this server at `https://mcp.emporiaenergy.com/streamable`. Try that first. Run this one if you want the login kept in your own Cloudflare account, or if the hosted server doesn't work for you.

## How it works

The tools and the Emporia API client come from the published `@emporiaenergy/emporia-mcp` package, unmodified. This repository adds only what Workers needs:

| File | Purpose |
| --- | --- |
| `src/index.ts` | OAuth server, so MCP clients can connect |
| `src/authorize.ts` | Sign-in page, protected by a passphrase you choose |
| `src/mcp.ts` | Streamable HTTP endpoint at `/mcp` |
| `src/emporia-auth.ts` | Signs in to Emporia with the Worker's secrets |

You need a native Emporia account (email and password). Accounts created through Google or Apple don't work, which is an upstream limit.

## Deploy

```bash
npm ci
```

```bash
npx wrangler login
```

Create a passphrase, and save it in your password manager:

```bash
openssl rand -base64 24
```

Copy `.dev.vars.example` to `.dev.vars` and fill in the three values. Git ignores that file. If your password contains `$`, write it as `\$`. Then deploy with it:

```bash
npx wrangler deploy --secrets-file .dev.vars
```

The first deploy creates the KV namespace. Wrangler prints the Worker's URL when it finishes.

## Connect

In Claude, add a custom connector with the URL `https://<your-worker-url>/mcp`. A sign-in page opens. Check that it names the app you are connecting, then enter the passphrase.

Anyone with the passphrase can read your energy data. Changing it blocks new sign-ins but doesn't disconnect existing clients. To disconnect everything, delete all keys in the `OAUTH_KV` namespace.

## Update to a new upstream release

Dependabot checks npm daily and opens a pull request for each release. CI runs the Worker with the new version and fails if upstream has moved the files this project imports, or if the Worker's tools no longer match the package's. If it passes, merge and run `npm run deploy`.

To do it by hand:

```bash
npm install --save-exact @emporiaenergy/emporia-mcp@latest
```

```bash
npm run typecheck && npm test && npm run deploy
```

The tests use a fake Emporia API, so they can't detect a change in Emporia's cloud.

## Develop

`npm run dev` serves the Worker at `http://localhost:8787` with the values in `.dev.vars`. `npm test` needs no credentials.
