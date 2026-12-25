# wa-markov-bot

A WhatsApp group chatbot that learns word transitions from group messages and sometimes joins in, inspired by [nMarkov](https://nmarkov.xyz/). Uses [whatsapp-web.js](https://github.com/wwebjs/whatsapp-web.js) and Node's built-in SQLite.

> `whatsapp-web.js` is an unofficial client. WhatsApp can ban accounts that use it; a dedicated number is recommended.

## Behavior

- Works only in WhatsApp **groups**. DMs, status, broadcasts, and channels are ignored.
- Groups are opt-in. Only enabled groups learn or receive automatic messages.
- When a group is enabled with `!markov groups add`, the bot imports recent group history from WhatsApp Web (up to `MAX_MESSAGES_PER_GROUP` messages) so it can work right away.
- Every command except `help` requires a **group admin**. There is no owner account or owner-only command.
- The prefix is defined by `COMMAND_PREFIX` in `src/config.js` and defaults to `!markov`.
- Default automatic reply probability: `5%` per eligible incoming message.

| Command                       | Effect                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `!markov help`                | Show all commands (available to everyone)                                              |
| `!markov groups add`          | Enable this group, importing recent history; resumes from saved history if present     |
| `!markov groups remove`       | Disable this group; saved history is kept                                              |
| `!markov trigger`             | Generate and send one message now                                                      |
| `!markov probability`         | Show this group's automatic trigger probability                                        |
| `!markov probability <0-100>` | Set the probability (up to 2 decimal places, `0` disables automatic replies)           |
| `!markov stats`               | Show status, stored message count, probability, and model size                         |
| `!markov reset confirm`       | Delete this group's messages and learned model; enabled state and probability are kept |

Command messages are not learned, and generated replies are never persisted or fed back into training.

## Persistence and limits

Runtime data lives in `DATA_DIR` (default `./data`):

```text
$DATA_DIR/
  registry.sqlite
  groups/<sha256-of-group-jid>.sqlite
  wwebjs_cache/
```

Each group has its own SQLite database; messages are never mixed between groups. Duplicate WhatsApp message IDs are ignored.

On `groups add`, the bot tries to fetch up to `MAX_MESSAGES_PER_GROUP` recent messages from WhatsApp Web, skipping commands, blank messages, and its own messages. Imported messages are stored through the same duplicate filtering and cap. Available history depends on WhatsApp Web sync; if the fetch fails, the group is still enabled and learns from new messages.

`MAX_MESSAGES_PER_GROUP` caps stored inbound messages per group (default `2000`) and limits history import. When the cap is exceeded, the oldest messages are deleted in batches and that group's in-memory Markov model is rebuilt. On restart, enabled groups are restored by replaying their retained messages.

`groups remove` disables learning and automatic replies without deleting data. `reset confirm` deletes the group's database file, clearing all stored messages and learned context.

Data is stored unencrypted; protect the data directory with OS permissions (the service uses `UMask=0077`, and the app sets umask `0077`).

## Spam guard

Outbound bot messages are rate-limited per group with an in-memory rolling window. Defaults are `20` messages per `60` seconds (`RATE_LIMIT_MAX_MESSAGES`, `RATE_LIMIT_WINDOW_SECONDS`). The guard counts automatic replies, manual `trigger` sends, command replies, and error replies.

When the limit is reached, excess automatic replies and command replies are dropped, and a warning is logged at most once per window per group. A rate-limited manual `trigger` receives a short notice at most once per window. The limiter is not persisted and resets when the process restarts.

## Configuration

| Variable                    | Default          | Purpose                                                       |
| --------------------------- | ---------------- | ------------------------------------------------------------- |
| `DATA_DIR`                  | `./data`         | SQLite databases and WhatsApp Web version cache               |
| `AUTH_DIR`                  | `./.wwebjs_auth` | `LocalAuth` session directory                                 |
| `MAX_MESSAGES_PER_GROUP`    | `2000`           | Maximum retained inbound messages and history import limit    |
| `RATE_LIMIT_MAX_MESSAGES`   | `20`             | Maximum bot messages per group per rolling window             |
| `RATE_LIMIT_WINDOW_SECONDS` | `60`             | Rolling window for the per-group outbound rate limit          |
| `PUPPETEER_EXECUTABLE_PATH` | unset            | Chromium/Chrome executable; required in Docker, useful in Nix |

Requirements: **Node.js 24+** and Chromium/Chrome. On first start (or after logout), scan the QR code printed in the logs via WhatsApp → Linked devices.

## Local development

```bash
npm ci
nix develop          # optional: Node + Chromium; skips Puppeteer browser download
npm start
npm test
npm run lint
```

On Nix, run `npm start` from inside `nix develop`. Without Nix, install Node 24+ and Chromium and set `PUPPETEER_EXECUTABLE_PATH` if Chromium is not discovered automatically.

## Linux server (recommended: native systemd)

Chromium is the main resource cost; Docker adds daemon, image, and build overhead. On a lightweight or resource-constrained Linux machine, run natively:

1. Install Node.js 24+ and Chromium. Confirm `node --version`, `node -e "require('node:sqlite')"`, and `chromium --version`.
2. Copy the project to `/opt/wa-markov-bot` and install production dependencies:
   ```bash
   cd /opt/wa-markov-bot
   PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev
   ```
3. Create a service user and writable state directory:
   ```bash
   sudo useradd --system --home-dir /var/lib/wa-markov-bot --shell /usr/sbin/nologin wa-markov
   sudo install -d -o wa-markov -g wa-markov -m 700 /var/lib/wa-markov-bot
   ```
4. Install the environment file and unit, adjusting paths if needed:
   ```bash
   sudo install -m 600 deploy/wa-markov-bot.env.example /etc/wa-markov-bot.env
   sudo install -m 644 deploy/wa-markov-bot.service /etc/systemd/system/wa-markov-bot.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now wa-markov-bot
   journalctl -u wa-markov-bot -f
   ```
5. Scan the QR shown in the journal. Keep `/var/lib/wa-markov-bot` persistent.

The unit assumes Node at `/usr/bin/node` and Chromium at `/usr/bin/chromium`; edit `ExecStart` and the environment file to match your installation.

## Docker (optional)

The image installs Debian Chromium and runs as the non-root `node` user. State lives in volume `/data`.

```bash
docker build -t wa-markov-bot .
docker run -d \
  --name wa-markov-bot \
  --restart unless-stopped \
  --init \
  -v wa-markov-data:/data \
  wa-markov-bot
docker logs -f wa-markov-bot
```

Scan the QR from the container logs. Set `-e MAX_MESSAGES_PER_GROUP=1000` to override the cap. Building on a low-memory machine is slow; prefer building the image on a stronger machine if needed.

## Project layout

```text
main.js                 WhatsApp client wiring and process lifecycle
src/config.js           Constants and environment configuration
src/bot.js              Message flow, commands, admin checks, triggers
src/commands.js         Command parsing, probability validation, help
src/markov.js           Order-2 word Markov chain
src/storage.js          Per-group SQLite persistence
deploy/                 systemd unit and environment example
test/                   node:test suite
Dockerfile              Optional container build
AGENTS.md               Rules and architecture notes for future agents
```

## AI disclaimer

This project was developed with AI assistance using the model `deepseek-v4.1-flash` through the `omp` coding-agent harness.
