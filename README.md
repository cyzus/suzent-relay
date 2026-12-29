# Suzent Relay

English | [简体中文](README.zh-CN.md)

Your own relay for **[Suzent](https://github.com/cyzus/suzent)**: reach the
Suzent on your computer from the Suzent app on your phone, and let services such
as GitHub call your webhooks, from anywhere. No port forwarding, no VPN, and no
server you don't run yourself.

```
desktop Suzent ──outbound WSS──▶  your relay  ◀──HTTPS/WSS── Suzent on your phone
                                       ▲
                                       └──── HTTPS POST /hooks/… ── GitHub, scripts
```

Your computer dials **out** to the relay and keeps the connection open. The
phone and webhook callers send their requests to the relay, which passes them
down that connection: HTTP, streaming (SSE) and WebSockets. Phone traffic is
end-to-end encrypted between the app and your computer, so the relay only ever
sees ciphertext.

Suzent has **no hosted relay**. You deploy this one, so the traffic stays on
infrastructure you control.

## Deploy

Pick one. Each takes a few minutes.

### Option A: Cloudflare Workers (free, no server)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cyzus/suzent-relay)

Or from a clone:

```bash
git clone https://github.com/cyzus/suzent-relay && cd suzent-relay
npm install
npx wrangler deploy        # prints https://suzent-relay.<you>.workers.dev
npx wrangler secret put RELAY_REGISTRATION_KEY   # recommended, see below
```

This runs on the Workers **Free plan**, using SQLite-backed Durable Objects with
WebSocket hibernation, so an idle connection costs next to nothing. TLS and a
`*.workers.dev` hostname come with it. To use your own domain, uncomment
`routes` in `wrangler.jsonc`.

### Option B: Docker with automatic HTTPS (any VPS)

You need a server with ports 80 and 443 open and a DNS record pointing at it.

```bash
git clone https://github.com/cyzus/suzent-relay && cd suzent-relay
cp .env.example .env       # set RELAY_DOMAIN and RELAY_REGISTRATION_KEY
docker compose up -d
```

[Caddy](https://caddyserver.com) obtains and renews the Let's Encrypt
certificate on its own. Your relay is at `https://relay.example.com`.

### Option C: Behind your own reverse proxy

```bash
docker run -d --restart unless-stopped -p 127.0.0.1:8787:8787 ghcr.io/cyzus/suzent-relay
# or, without Docker (Node ≥ 20):
npx github:cyzus/suzent-relay
```

Then proxy your HTTPS hostname to `127.0.0.1:8787`. WebSockets must be allowed
and responses must not be buffered:

<details>
<summary>nginx</summary>

```nginx
location / {
    # Request paths carry the routing token: keep them out of the log.
    access_log off;
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_buffering off;
    proxy_read_timeout 1h;
    client_max_body_size 128m;
}
```
</details>

<details>
<summary>Caddy</summary>

```
relay.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```
</details>

Check it with `curl https://relay.example.com/healthz`.

## Connect Suzent

1. On your computer, open **Settings → Devices → Relay** in Suzent.
2. Enter your relay's `https://` address and, if you set one, the registration
   key. Suzent connects and shows **Connected**.
3. Pair your phone by scanning the QR code as usual. The QR code now carries
   the relay address, so the phone uses it whenever it can't reach your
   computer directly.

Webhook tasks in **Settings → Automation** then also show a relay URL you can
give to GitHub and other services on the internet.

Suzent only keeps the relay connection while it is running, so turn on the
**Background Service** if you want your phone to reach it with the window
closed.

## Configuration

Set everything through environment variables: in `.env` for Docker, or with
`wrangler secret put NAME` (secrets) or `vars` in `wrangler.jsonc` (plain
settings) on Cloudflare. All of them are optional.

| Variable | Meaning |
| --- | --- |
| `RELAY_REGISTRATION_KEY` | A shared key desktops must present before they can register. Paste it into Suzent as the registration key. |
| `RELAY_TOKEN_SECRET` | Use per-user signed tokens instead of a shared key. Useful when you run one relay for a team (see below). Takes precedence over `RELAY_REGISTRATION_KEY`. |
| `RELAY_TOKEN_MESSAGE` | What a desktop without a valid relay token is told, e.g. how to get one (default: `A valid relay token is required`). |
| `PORT` / `HOST` | Listen address (Node: `8787` / `0.0.0.0`). |
| `MAX_BODY_MB` | Request-body cap in MB (Node: `128`. Cloudflare: `100` for desktops on protocol 2, a fixed 24 for older ones). |
| `MAX_BUFFERED_MB` | Node: cap on all request bodies held in memory at once, in MB (`512`); over it, `503`. Bodies to protocol-2 desktops are streamed and don't count. |
| `MAX_AGENTS` | Node: most desktops at once (`10000`). |
| `MAX_REQUESTS_PER_AGENT` / `MAX_SOCKETS_PER_AGENT` | Concurrent HTTP requests / bridged WebSockets per desktop (`256` each). Both editions apply both caps and refuse with `503`. |
| `MAX_CONNECTIONS` | Node: TCP connection cap for the process (unset: no cap). |
| `FLOW_STREAM_WINDOW_KB` | Protocol-3 desktops: how many KB of one stream a desktop may send ahead of the relay (`1024`). Raise (e.g. `16384`) on high-RTT links; the ack eager threshold auto-scales up to `512 KiB` and Cloudflare's response `QUEUE_MARK` scales up to `1 MiB`. See [protocol 3](docs/PROTOCOL.md#protocol-3). |
| `FLOW_BODY_WINDOW_KB` | Protocol-2/3 streamed request uploads: how many KB the relay sends ahead of the desktop's `hack`s (`4096`, minimum `256`). Raise (e.g. `16384`) on high-RTT links for higher upload throughput. |
| `FLOW_HIGH_WATER_MB` / `FLOW_LOW_WATER_MB` | Node: stop reading a desktop once one of its phones has this much queued, and read again below the low mark (`8` / `1`). A safety net for protocol-3 desktops. See [flow control](docs/PROTOCOL.md#flow-control-node-edition). |
| `STALL_TIMEOUT_S` | Cut off a phone that reads nothing for this many seconds (Node), or a protocol-2 desktop that takes in none of an upload (both editions) (`60`). See [flow control](docs/PROTOCOL.md#flow-control-node-edition). |
| `RESUME_GRACE_S` | How long phone sockets wait for a desktop whose connection dropped to [resume](docs/PROTOCOL.md#resume) (`30`). |
| `RELAY_PROTOCOL` | Newest protocol offered to desktops (`3`). `2` turns off [per-stream flow control](docs/PROTOCOL.md#protocol-3); `1` also turns off [protocol 2](docs/PROTOCOL.md#protocol-2) (streamed uploads, binary frames). |
| `LOCATION_HINT` | Cloudflare only: where tunnels live — `"auto"` places each desktop in its nearest macro-region (`apac`, `enam`, `wnam`, `weur`) with 1-hop same-region routing, parallel cross-region fallback, and automatic cross-region takeover (`4000`); or set a fixed hint such as `apac`, `enam`, `weur`. Changing it moves each desktop on next redial without dropping phones still finding old tunnels. |
| `DEFAULT_LOCATION_HINT` | Cloudflare only: fallback macro-region when `LOCATION_HINT=auto` and `request.cf` has no continent (`apac`). |
| `LEGACY_FALLBACK` | Cloudflare only: set `0` to stop probing legacy un-hinted tunnels once every desktop has reconnected under `LOCATION_HINT` (`1`). |
| `TURN_URLS` / `TURN_SECRET` / `TURN_TTL` | Serve TURN credentials for the phone's live view of the desktop browser (WebRTC). `TURN_PROVIDER=coturn` (the default). |
| `TURN_PROVIDER` | `coturn` (default) or `cloudflare` — which TURN service `/turn` mints credentials from (see below). |
| `TURN_KEY_ID` / `TURN_KEY_API_TOKEN` | A Cloudflare TURN key (dashboard → Calls), needed when `TURN_PROVIDER=cloudflare`. |
| `TURN_CACHE_S` | Isolate cache TTL in seconds for `TURN_PROVIDER=cloudflare` credentials (default `600`, capped at `TURN_TTL / 2`; set `0` to disable). |
| `TURN_API_URL` | Override the Cloudflare credentials API base. For tests; leave it unset otherwise. |
| `APNS_KEY_FILE` or `APNS_KEY`, plus `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC` | Phone notifications (see below). |
| `FCM_SERVICE_ACCOUNT_FILE` or `FCM_SERVICE_ACCOUNT` | Android phone notifications through Firebase (see below). |

The relay also contains push-notification (APNs/FCM) and TURN support inherited
from upstream. Suzent doesn't use them yet; leave those variables unset.

### Who can use your relay

With no key set, anyone who knows your relay's address can open tunnels on it.
They still can't reach *your* computer: that takes its 256-bit channel token,
and phone traffic additionally needs your computer's key from the pairing QR
code. Set `RELAY_REGISTRATION_KEY` anyway, to keep strangers from using your
server at all.

To share one relay between several people and be able to cut off individuals,
set `RELAY_TOKEN_SECRET` and mint a token for each person:

```bash
RELAY_TOKEN_SECRET=… npm run mint-token -- alice 365     # user id, days valid
# Docker: docker compose exec relay node scripts/mint-token.mjs alice
```

## Security

- **End-to-end encryption for phones.** The app and your computer run an
  authenticated key exchange over the tunnel, using your computer's public key
  from the pairing QR code, and encrypt everything after it with AES-256-GCM.
  Whoever runs the relay can't read or alter the traffic, and sessions have
  forward secrecy.
- **Webhooks are not end-to-end encrypted.** GitHub and similar services can only
  send plain HTTPS to the relay, so the relay sees webhook payloads. Suzent uses
  a separate channel for webhooks and accepts only `/hooks/` requests on it.
- **Offline webhooks.** The queue contains the request path, selected headers
  and body, which may include secrets. Node keeps it in memory. Cloudflare
  persists it in Durable Object storage. Each queue holds up to 100 requests
  and expires entries older than seven days on enqueue or replay.
- **Always serve it over HTTPS.** Channel tokens travel in the URL.
- **Revoking.** Reset the relay channel in Suzent's settings to cut off every
  phone and webhook URL that used it. Revoke a single phone in **Settings →
  Mobile** as usual.

## Development

```bash
npm install
npm start                    # Node edition on :8787
npx wrangler dev             # Cloudflare edition, locally

npm test                     # end-to-end suite against the Node edition
npm run test:cloudflare      # the same suite against `wrangler dev`
node test/e2e.mjs https://relay.example.com   # smoke-test a deployment
```

| File | |
| --- | --- |
| `index.mjs` | Node edition (the `ws` package is its only dependency) |
| `cloudflare/worker.mjs` | Cloudflare Workers + Durable Objects edition |
| `shared.mjs` | Code both editions use |
| `docs/PROTOCOL.md` | The wire protocol |

## Credits

Suzent Relay is a fork of [yetone/alma-relay](https://github.com/yetone/alma-relay)
by yetone, used under the MIT license. The wire protocol is unchanged, so
fixes from upstream can be merged as they are.

## License

[MIT](LICENSE)
