# Suzent Relay

[English](README.md) | 简体中文

**[Suzent](https://github.com/cyzus/suzent)** 的自部署中继：在任何地方用手机上的 Suzent App 连到你电脑上的 Suzent，也让 GitHub 这类服务能调用你的 webhook。不用端口转发，不用 VPN，也不经过任何不是你自己运行的服务器。

```
电脑上的 Suzent ──出站 WSS──▶  你的中继  ◀──HTTPS/WSS── 手机上的 Suzent
                                    ▲
                                    └──── HTTPS POST /hooks/… ── GitHub、脚本
```

电脑**主动连出去**并保持连接。手机和 webhook 调用方把请求发给中继，中继再顺着这条连接转给电脑，支持 HTTP、流式（SSE）和 WebSocket。手机流量在 App 和电脑之间端到端加密，中继只能看到密文。

Suzent **不提供官方中继**。中继由你自己部署，流量只经过你控制的服务器。

## 部署

三选一，每种都只要几分钟。

### 方式 A：Cloudflare Workers（免费，不需要服务器）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cyzus/suzent-relay)

或者从源码部署：

```bash
git clone https://github.com/cyzus/suzent-relay && cd suzent-relay
npm install
npx wrangler deploy        # 输出 https://suzent-relay.<你>.workers.dev
npx wrangler secret put RELAY_REGISTRATION_KEY   # 建议设置，见下文
```

运行在 Workers **免费套餐**上，使用基于 SQLite 的 Durable Objects 和 WebSocket 休眠，空闲连接几乎不产生费用。自带 TLS 和 `*.workers.dev` 域名。要用自己的域名，取消 `wrangler.jsonc` 里 `routes` 的注释。

### 方式 B：Docker + 自动 HTTPS（任意 VPS）

需要一台开放 80 和 443 端口、并有域名解析到它的服务器。

```bash
git clone https://github.com/cyzus/suzent-relay && cd suzent-relay
cp .env.example .env       # 设置 RELAY_DOMAIN 和 RELAY_REGISTRATION_KEY
docker compose up -d
```

[Caddy](https://caddyserver.com) 会自动申请和续期 Let's Encrypt 证书。中继地址是 `https://relay.example.com`。

### 方式 C：放在你自己的反向代理后面

```bash
docker run -d --restart unless-stopped -p 127.0.0.1:8787:8787 ghcr.io/cyzus/suzent-relay
# 或者不用 Docker（Node ≥ 20）：
npx github:cyzus/suzent-relay
```

然后把你的 HTTPS 域名反代到 `127.0.0.1:8787`。注意要允许 WebSocket，并关闭响应
缓冲（nginx 和 Caddy 的配置示例见[英文 README](README.md#option-c-behind-your-own-reverse-proxy)）。
nginx 还要加上 `access_log off;`：请求路径里带着路由令牌，不该留在访问日志里。

用 `curl https://relay.example.com/healthz` 检查是否正常。

## 连接 Suzent

1. 在电脑上打开 Suzent 的 **设置 → 设备 → 中继**。
2. 填入中继的 `https://` 地址；如果设置了注册密钥，也一起填上。Suzent 连上后会显示**已连接**。
3. 照常扫码配对手机。二维码里会带上中继地址，手机连不上电脑时就自动走中继。

之后 **设置 → 自动化** 里的 webhook 任务也会显示一个中继地址，可以填给 GitHub 等公网服务。

Suzent 只在运行时保持中继连接。想在关掉窗口后手机仍能连上，请开启**后台服务**。

## 配置

所有配置都通过环境变量：Docker 写在 `.env` 里；Cloudflare 用 `wrangler secret put NAME`（密钥）或 `wrangler.jsonc` 的 `vars`（普通设置）。全部可选，完整列表见[英文 README](README.md#configuration)。最常用的两个：

| 变量 | 含义 |
| --- | --- |
| `RELAY_REGISTRATION_KEY` | 共享密钥。桌面端必须带上它才能注册，在 Suzent 里填为注册密钥即可。 |
| `RELAY_TOKEN_SECRET` | 改用按用户签发的令牌，适合一个中继给团队共用（见下文）。设置后优先于 `RELAY_REGISTRATION_KEY`。 |
| `RELAY_TOKEN_MESSAGE` | 桌面端没有有效令牌时收到的提示，比如告诉对方去哪儿领令牌（默认 `A valid relay token is required`）。 |
| `PORT` / `HOST` | 监听地址（Node 版默认 `8787` / `0.0.0.0`）。 |
| `MAX_BODY_MB` | 请求体上限，单位 MB（Node 版默认 128；Cloudflare 版对协议 2 的桌面端默认 100，对旧桌面端固定为 24）。 |
| `MAX_BUFFERED_MB` | Node 版：同时缓存在内存里的请求体总量上限，单位 MB（默认 512），超出返回 `503`。发给协议 2 桌面端的请求体是流式转发的，不计入。 |
| `MAX_AGENTS` | Node 版：同时在线的桌面端上限（默认 10000）。 |
| `MAX_REQUESTS_PER_AGENT` / `MAX_SOCKETS_PER_AGENT` | 每台桌面端的并发 HTTP 请求 / 已桥接的 WebSocket 上限（默认各 256）。两个版本都会执行这两个上限，超出时返回 `503`。 |
| `MAX_CONNECTIONS` | Node 版：进程的 TCP 连接上限（默认不限）。 |
| `FLOW_STREAM_WINDOW_KB` | 协议 3 的桌面端：每条流最多领先 relay 多少 KB（默认 `1024`）。高延迟链路可调大（如 `16384`），ack 立即发送阈值会自动按窗口扩展至最高 `512 KiB`，Cloudflare 响应队列水位同步扩展至最高 `1 MiB`。见[协议 3](docs/PROTOCOL.md#protocol-3)。 |
| `FLOW_BODY_WINDOW_KB` | 协议 2/3 流式请求体上传：relay 最多领先桌面端 `hack` 发送多少 KB（默认 `4096`，最小 `256`）。高延迟链路可调大（如 `16384`）以提升上传带宽延迟积上限。 |
| `FLOW_HIGH_WATER_MB` / `FLOW_LOW_WATER_MB` | Node 版：某个手机端积压到这么多 MB 时暂停读取对应桌面端，降到低水位以下再恢复。默认 8 / 1。对协议 3 的桌面端只是兜底。见[流控](docs/PROTOCOL.md#flow-control-node-edition)。 |
| `RESUME_GRACE_S` | 桌面端连接断开后，手机端连接等它[续接](docs/PROTOCOL.md#resume)多少秒。默认 30。 |
| `STALL_TIMEOUT_S` | 手机端这么多秒读不走任何数据就断开（Node 版）；协议 2 的桌面端这么多秒不接收上传数据也会被断开（两个版本都有）。默认 60。见[流控](docs/PROTOCOL.md#flow-control-node-edition)。 |
| `RELAY_PROTOCOL` | 向桌面端提供的最高协议版本（默认 `3`）。设为 `2` 关闭[按流流控](docs/PROTOCOL.md#protocol-3)；设为 `1` 连[协议 2](docs/PROTOCOL.md#protocol-2)（流式上传、二进制帧）也关掉。 |
| `LOCATION_HINT` | 仅 Cloudflare：指定隧道所在区域。设为 `auto` 会按 `request.cf` 将每台桌面端就近放入 `apac`、`enam`、`wnam`、`weur` 四个大区（同区 1 跳直达、跨区/迁移并行探测、跨区重连自动 `4000` 顶号）；也可设为固定值如 `apac`、`enam`、`weur`。修改后桌面端下次重连自动迁移，旧隧道仍可被手机找到。 |
| `DEFAULT_LOCATION_HINT` | 仅 Cloudflare：`LOCATION_HINT=auto` 且缺少 `request.cf` 时的回退大区（默认 `apac`）。 |
| `LEGACY_FALLBACK` | 仅 Cloudflare：设为 `0` 可在所有桌面端迁移完成后跳过对旧无前缀隧道的探测（默认 `1`）。 |
| `TURN_URLS` / `TURN_SECRET` / `TURN_TTL` | 为手机实时查看桌面浏览器（WebRTC）签发 TURN 凭据。即 `TURN_PROVIDER=coturn`（默认）。 |
| `TURN_PROVIDER` | `coturn`（默认）或 `cloudflare`——`/turn` 从哪个 TURN 服务签发凭据（见下文）。 |
| `TURN_KEY_ID` / `TURN_KEY_API_TOKEN` | Cloudflare 的 TURN 密钥（控制台 → Calls），`TURN_PROVIDER=cloudflare` 时必填。 |
| `TURN_CACHE_S` | `TURN_PROVIDER=cloudflare` 时单个 isolate 内的凭据缓存秒数（默认 `600`，上限 `TURN_TTL / 2`；设为 `0` 关闭）。 |
| `TURN_API_URL` | 覆盖 Cloudflare 凭据 API 的地址。仅供测试使用，平时不要设置。 |
| `APNS_KEY_FILE` 或 `APNS_KEY`，以及 `APNS_KEY_ID`、`APNS_TEAM_ID`、`APNS_TOPIC` | 手机通知（见下文）。 |
| `FCM_SERVICE_ACCOUNT_FILE` 或 `FCM_SERVICE_ACCOUNT` | 通过 Firebase 给 Android 手机发通知（见下文）。 |

中继里还有推送通知（APNs/FCM）和 TURN 支持，Suzent 暂时不用，相关变量留空即可。

### 谁能使用你的中继

不设密钥时，任何知道中继地址的人都能在上面开隧道，但他们依然连不到*你的*
电脑，因为那需要你那台电脑 256 位的连接码。个人自用通常这样就够了。不想让陌生人
用你的服务器，就设置 `RELAY_REGISTRATION_KEY`。

如果要给团队共用一个中继，并且能单独停用某个人，就设置 `RELAY_TOKEN_SECRET`，
给每个人签发一个令牌：

```bash
RELAY_TOKEN_SECRET=… npm run mint-token -- alice 365     # 用户 ID、有效天数
# Docker：docker compose exec relay node scripts/mint-token.mjs alice
```

令牌是标准的 HS256 JWT（`aud: "alma-relay"`、`sub`、`exp`），用任何 JWT 库都能
签发。更换密钥会让所有已签发的令牌一起失效。

### 手机通知

手机锁屏后，iOS App 没法保持连接，所以“回复完成”“Suzent 有问题要问你”这类提醒
要走 Apple 推送，由中继代桌面端发出。Apple 只接受给 App 签名的那个开发者团队的
密钥发来的推送，**所以自托管中继没法给官方 Suzent iOS App 发通知**，其余功能都
不受影响。如果你自己编译 iOS App，可以给中继配上你自己的密钥：

```bash
APNS_KEY_FILE=/path/AuthKey_XXXX.p8 APNS_KEY_ID=XXXX APNS_TEAM_ID=YYYY APNS_TOPIC=your.bundle.id
# Cloudflare：wrangler secret put APNS_KEY < AuthKey_XXXX.p8（以及 APNS_KEY_ID、APNS_TEAM_ID）
```

Android 手机走 Firebase Cloud Messaging。把 Firebase 项目的服务账号密钥交给中继
（Firebase 控制台 → 项目设置 → 服务账号 → 生成新的私钥）：

```bash
FCM_SERVICE_ACCOUNT_FILE=/path/service-account.json
# Cloudflare：wrangler secret put FCM_SERVICE_ACCOUNT < service-account.json
```

和 APNs 一样，Firebase 只会把推送送到这个密钥所属项目的 App。只配了其中一种密钥时，
另一种手机会收到 `ApnsUnsupported` / `FcmUnsupported`。

两种密钥都没有配置时，中继会回复 `unsupported`，桌面端之后就不会再请求推送。

### 实时浏览器画面用的 TURN

手机可以通过 WebRTC 实时查看桌面端的浏览器。在大多数网络环境下这需要一台 TURN
服务器。Docker 部署方案里已经带了 coturn：

```bash
# 写进 .env：
TURN_SECRET=<一串足够长的随机字符>
TURN_URLS=stun:relay.example.com:3478,turn:relay.example.com:3478?transport=udp,turn:relay.example.com:3478?transport=tcp

docker compose --profile turn up -d
```

防火墙需要放行 UDP/TCP `3478`和 UDP `49160-49200`。用 Cloudflare 部署的话，
把 coturn 跑在别的机器上，再给 Worker 配上 `TURN_URLS` / `TURN_SECRET`。中继
只负责签发短期凭据，音视频数据不会经过它。

#### Cloudflare 的 TURN

不想自己维护 coturn 的话，中继也可以改为从 Cloudflare 的托管 TURN
（`turn.cloudflare.com`，anycast；与 Realtime SFU 搭配使用免费，否则按出站
流量计费）签发凭据。Cloudflare 不讲 coturn 的 static-auth-secret 那套——TURN
密钥不能直接当 `turn.cloudflare.com` 的凭据用，只能通过他们的凭据 API 兑换，
所以 Cloudflare 上的中继是指向这个 API 的：

1. 在控制台创建 TURN 密钥（Calls → TURN keys），保管好其中的 **Token ID** 和
   **API token**，它们只应存在于服务端。
2. 给 Worker 配上：

   ```bash
   TURN_PROVIDER=cloudflare
   TURN_KEY_ID=<Token ID>
   TURN_KEY_API_TOKEN=<API token>
   ```

中继会为每次请求兑换一个短期凭据，用一个不可反推的 id 标注它（用于 Cloudflare
的用量统计），然后在 `/turn` 里返回 API 给的 `iceServers` 以及自己要求的
ttl。兑换失败返回 `502`，和未配置时的 `404` 区分开。Node 版同样支持这个
provider，变量相同。

## 安全

- **手机流量端到端加密。** App 和电脑在隧道里用配对二维码里的电脑公钥做一次带认证的密钥交换，之后的内容全部用 AES-256-GCM 加密。运行中继的人既读不到也改不了，并且有前向保密。
- **Webhook 不是端到端加密的。** GitHub 这类服务只能用普通 HTTPS 发给中继，所以中继能看到 webhook 内容。Suzent 为 webhook 单独用一个频道，这个频道只接受 `/hooks/` 请求。
- **离线 webhook。** 队列保存请求路径、部分请求头和正文，其中可能包含密钥。Node 版保存在内存里，Cloudflare 版写入 Durable Object 存储。每个队列最多保留 100 条请求，入队或重放时清理超过 7 天的记录。
- **一定要用 HTTPS。** 频道 token 在 URL 里传输。
- **吊销。** 在 Suzent 设置里重置中继频道，所有经它连接的手机和 webhook 地址都会失效。单台手机照常在 **设置 → 设备** 里撤销。

## 致谢

Suzent Relay fork 自 yetone 的 [yetone/alma-relay](https://github.com/yetone/alma-relay)，遵循 MIT 协议。wire 协议没有改动，上游的修复可以直接合并过来。

## 许可证

[MIT](LICENSE)
