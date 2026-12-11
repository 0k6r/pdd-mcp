# pdd-mcp

Local MCP server (stdio) that lets Claude search Pinduoduo (拼多多) products through the
official **多多进宝 (Duoduo Jinbao)** affiliate API of the Pinduoduo Open Platform.

Ask Claude things like *"find wireless earbuds under 100 yuan on Pinduoduo, flagship stores only"*.

## Tools

| Tool | What it does |
|---|---|
| `pdd_search` | Keyword search (Chinese works best) with price range, sort, coupon / shop-type / brand filters, pagination; optional links for the first 20 items |
| `pdd_goods_detail` | Details for 1–5 products: description, gallery, ratings, coupon, link |
| `pdd_get_link` | Purchase link for one product |
| `pdd_setup` | Read-only: settings status, PID authorization (备案) check and link, list of PIDs |
| `pdd_create_pid` | Creates a PID in your account. Only registered with `PDD_ALLOW_CREATE_PID=1` |

Prices are converted from fen to CNY. `price_yuan` is the group-buy price of the cheapest SKU;
`price_after_coupon_yuan` subtracts the coupon only when it is active and its threshold is met.
Links are 多多进宝 **affiliate** links tied to your PID.

## Requirements

- Node.js ≥ 24 (TypeScript runs natively, no build step)
- A 多多进宝 developer account: `client_id`, `client_secret` and a PID

## Getting the keys

1. Register as a developer at <https://open.pinduoduo.com> and pass real-name verification (实名认证).
   A Chinese ID / phone number may be required — check this first.
2. Create an application of type **多多客联盟**; copy `client_id` and `client_secret` from the app card.
3. At <https://jinbao.pinduoduo.com> bind the `client_id` to your 多多进宝 account.
4. Create a promotion position (PID) in the 进宝 cabinet (推广位管理).
5. After connecting the server, ask Claude to run `pdd_setup`. If the PID is not authorized,
   `pdd_setup` with `authorize_link` returns a link: open it on a phone with the Pinduoduo app and confirm.

## Install and connect

```bash
npm install
npm test
```

Put the keys in an env file outside the project, readable only by you:

```bash
mkdir -p ~/.config/pdd-mcp && cp .env.example ~/.config/pdd-mcp/.env && chmod 600 ~/.config/pdd-mcp/.env
```

Fill in `PDD_CLIENT_ID`, `PDD_CLIENT_SECRET`, `PDD_PID`, then register the server for your user
(the secrets stay in the env file, not in the Claude config):

```bash
claude mcp add pinduoduo -s user -- node /ABSOLUTE/PATH/TO/pdd-mcp/src/index.ts
```

Restart Claude Code and check with `/mcp`.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PDD_CLIENT_ID`, `PDD_CLIENT_SECRET` | — | App credentials |
| `PDD_PID` | — | Promotion position, e.g. `12345678_123456789` |
| `PDD_UID` | `claude` | Sent as `custom_parameters {"uid":…}`; the PID authorization is tied to it. Empty value = do not send |
| `PDD_TIMEOUT_MS` | `15000` | Gateway timeout |
| `PDD_ALLOW_CREATE_PID` | off | `1` exposes `pdd_create_pid` |
| `PDD_ENV_FILE` | `~/.config/pdd-mcp/.env` | Env file location; non-empty environment variables win over it |

## Security notes

- The gateway URL is fixed (`https://gw-api.pinduoduo.com/api/router`), redirects are refused.
- The secret is used only to sign requests; it is never logged or returned to the model.
- Seller-provided text (titles, shop names, tags) is cleaned, length-limited and marked as untrusted
  in the tool descriptions; only `https://` URLs are passed through.
- Consider a Claude Code deny rule for writes to `~/.config/pdd-mcp/`.

## Not verified against the live API yet

The protocol was implemented from open-source SDKs and typings generated from the official docs,
not from a live account. On the first real calls check: signature case acceptance, `page_size`
bounds, error codes (`60001`, `20004`, `70031`, `10016`) and their texts.

## Development

```bash
npm run typecheck
npm test
```
