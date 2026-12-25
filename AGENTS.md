# AGENTS.md — wa-markov-bot

WhatsApp group Markov-chain bot inspired by [nMarkov](https://nmarkov.xyz/). nMarkov is closed-source; match its observable behavior only. Runtime: modern JavaScript (ESM), `whatsapp-web.js`, built-in `node:sqlite`.

## Rules

1. **Modern JavaScript only.** Keep `"type": "module"` and ESM imports. `whatsapp-web.js` is CommonJS; import its default export as shown in `main.js`.
2. **Minimal diffs.** Reuse existing modules and conventions. Do not add a dependency unless clearly needed. Do not invent APIs or dependencies: verify them against the installed package source/types first.
3. **Validation.** Run `npm run lint` and `npm test` after changes. Tests use Node's built-in `node --test`; do not add a test framework. Node must be >= 24 because storage uses `node:sqlite`.
4. **Nix.** Extend `flake.nix` whenever development needs another tool. The dev shell provides Node.js and Chromium and exports `PUPPETEER_EXECUTABLE_PATH` for the Nix Chromium binary.
5. **Docker-aware, systemd-first.** Keep runtime paths configurable (`DATA_DIR`, `AUTH_DIR`, `MAX_MESSAGES_PER_GROUP`, `RATE_LIMIT_MAX_MESSAGES`, `RATE_LIMIT_WINDOW_SECONDS`, `PUPPETEER_EXECUTABLE_PATH`), keep state out of the source tree, and preserve graceful SIGTERM shutdown. The Dockerfile is for users who want it; native systemd is the recommended lightweight deployment on resource-constrained Linux machines. Docker is not installed in this development environment.
6. **Group-only scope.** Only messages whose chat JID ends in `@g.us` are processed. DMs, status, broadcasts, and channels are ignored. Listen to `message`, not `message_create`, so the bot never learns from or replies to its own messages.
7. **Admin-only commands; no owner logic.** Every command except `help` requires the sender to be a current group admin (`isAdmin` or `isSuperAdmin` from the live group chat). There is **no owner concept**: do not add owner env vars, owner-only commands, or owner checks anywhere.
8. **Command prefix.** Keep `COMMAND_PREFIX` as a single changeable constant in `src/config.js`; it is currently `!markov`. Do not re-add `groups list`.
9. **Per-group persistence and isolation.** `$DATA_DIR/registry.sqlite` holds group settings; each group has its own `$DATA_DIR/groups/<sha256(group JID)>.sqlite`. All message access goes through a group-scoped store; never query or train across groups. Store inbound messages only (never generated replies), ignore duplicate WhatsApp message IDs, and enforce `MAX_MESSAGES_PER_GROUP` (default 2000, env override) by deleting the oldest messages in batches and rebuilding that group's Markov chain. On `groups add`, fetch recent history with `chat.fetchMessages({ limit: maxMessagesPerGroup, fromMe: false })`, skip commands/blank/own messages, batch insert, deduplicate, and rebuild; a failed fetch warns and does not block enabling.
10. **Command semantics.** `groups add` enables the group (or resumes it from saved history), imports recent WhatsApp history, and makes the learned context usable immediately; `groups remove` only disables it and keeps history; `reset confirm` purges messages/model while preserving enabled state and probability; `trigger` sends one generated message manually; `probability` gets/sets the trigger chance (default 5%, range 0–100, up to 2 decimal places). `!markov` alone shows help.
11. **Outbound spam guard.** Every bot-sent message (`message.reply` and generated `client.sendMessage`) goes through a per-group sliding-window limiter (`RATE_LIMIT_MAX_MESSAGES` default 20, `RATE_LIMIT_WINDOW_SECONDS` default 60). Excess automatic replies and command replies are dropped; a rate-limited manual `trigger` gets at most one notice per window. Limiter state is in memory only; do not bypass it with direct sends or replies.
12. **Ask only when truly unclear.** Otherwise choose the conservative option and state it.
13. **Keep docs honest.** Update `README.md` when commands, configuration, or deployment behavior changes; update this file when rules or durable decisions change.

## Layout

| File                | Role                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `main.js`           | Wires `whatsapp-web.js` client, storage, bot, signals, QR/ready/disconnect logging              |
| `src/config.js`     | Constants and environment config                                                                |
| `src/bot.js`        | Group filtering, command execution, history import, learning, probability trigger, admin checks |
| `src/commands.js`   | Prefix parser, probability validation, help text                                                |
| `src/markov.js`     | Order-2 word Markov chain with BOS/EOS boundaries                                               |
| `src/rate-limit.js` | Per-group sliding-window outbound rate limiter                                                  |
| `src/storage.js`    | Registry plus one SQLite database per group                                                     |
| `test/`             | Built-in `node --test` coverage for model, storage, commands, bot flow                          |
| `deploy/`           | systemd unit and environment example                                                            |
| `Dockerfile`        | Optional Node 24 + Chromium container image                                                     |

## Commands

| Action        | Command          |
| ------------- | ---------------- |
| Run bot       | `npm start`      |
| Test          | `npm test`       |
| Lint          | `npm run lint`   |
| Format        | `npm run format` |
| Nix dev shell | `nix develop`    |

## Operational notes

- First login: QR is printed to stdout by `qrcode-terminal`. Session data persists under `$AUTH_DIR/session` via `LocalAuth`.
- `groups remove` closes the group's database handle, drops its in-memory model, and keeps the database file. Re-adding reloads it and backfills recent history from WhatsApp Web.
- History import runs only on a successful `groups add` (new or resumed). Calling `groups add` while already enabled does not re-fetch. `MAX_MESSAGES_PER_GROUP` doubles as the fetch limit because older imported messages would immediately be pruned.
- Pruning happens when a write exceeds the cap; the in-memory model is rebuilt from remaining rows (do not also add the new message to the rebuilt model).
- On startup, all enabled groups are loaded, their capped histories replayed into fresh Markov chains, and disabled groups remain unloaded. `stats` on a disabled group reports stored counts without loading a model.
- Admin lookup uses the live group chat (`client.getChatById`), compares normalized participant IDs (`_serialized` or `$1`), and falls back to `message.getContact()` for LID-addressed groups.
- All bot outbound sends share the per-group rate limiter (automatic replies, command replies, error replies, and manual triggers). Rate-limit state is in memory only and resets on restart.
- `whatsapp-web.js` is unofficial; WhatsApp account bans are possible.
