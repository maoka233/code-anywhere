# Code Anywhere

[![CI](https://github.com/maoka233/code-anywhere/actions/workflows/ci.yml/badge.svg)](https://github.com/maoka233/code-anywhere/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Keep a coding session running on your Mac and pick it up from a phone. Code Anywhere gives Pi (with built-in xAI `grok-4.7` Responses API support), Claude Code, and the Antigravity CLI a browser interface for the same local checkouts. Open a workspace, follow streamed output and tool calls, and return to the conversation after a connection drops.

[简体中文](README.zh-CN.md) · [Phone view](docs/media/workbench-mobile.png) · [Run the provider tests](#try-the-provider-tests) · [Releases](https://github.com/maoka233/code-anywhere/releases)

![Code Anywhere showing the workspace sidebar, a Pi session and the message composer](docs/media/workbench-desktop.png)

*The running web app, captured in Chromium with an isolated workspace and a scripted conversation. The desktop and phone views show the same session.*

```mermaid
flowchart LR
  Mobile["Phone / Desktop Browser (PWA)"] -->|HTTPS + Checkpoint Resume| Host["Code Anywhere Host\nFastify · Session Coordinator"]
  Host --> Pi["Pi Runtime\nxAI Responses API (grok-4.7)"]
  Host --> CC["Claude Code CLI"]
  Host --> AG["Antigravity CLI"]
  Pi --> Repo["Local Git Workspaces"]
  CC --> Repo
  AG --> Repo
```

## Run it on a Mac

Install Node.js 22.19 or later and npm. Pi is a project dependency. Claude Code and the Antigravity CLI each need their own local client and account to run model tasks.

```sh
git clone https://github.com/maoka233/code-anywhere.git
cd code-anywhere
npm ci
npm run build
npm start
```

Keep the host running. In a second terminal, run `npm run pair` in the same directory. Open the link it prints, or enter its one-time code at `http://127.0.0.1:4317`. A paired device can run tasks on the Mac, so give each device its own code.

For a phone, point your HTTPS reverse proxy or tunnel at `http://127.0.0.1:4317`. Set `publicOrigin` in the host’s existing `config.json` to that HTTPS origin, restart the host, and generate a new pairing code. The host listens on loopback. By default the data directory on macOS is `~/Library/Application Support/Pi Anywhere`, a name retained from the original project. Set `PI_ANYWHERE_DATA` to use an independent data directory for both the host and the pairing command.

## Use Grok (`grok-4.7` & xAI Responses API)

Grok is available through Pi’s configurable API provider route. Code Anywhere resolves known `grok-*` IDs in Pi’s xAI catalog and ships a pinned `grok-4.7` profile aligned with the xAI Responses API:

| Capability | Pinned `grok-4.7` configuration |
| --- | --- |
| Protocol & Endpoint | `openai-responses` · `https://api.x.ai/v1` ([xAI Responses API](https://docs.x.ai/developers/rest-api-reference/inference/responses)) |
| Context & Modalities | 500,000-token context window · text & image input |
| Reasoning Controls | `low`, `medium`, `high`, `xhigh` effort levels persisted per session |
| Session Routing | `sendSessionAffinityHeaders: true` (`openai` affinity format) |

The catalog describes what the client can request; use a model ID available to your own xAI account. [Provider implementation](server/providers.ts) · [Pinned profile](server/model-profile-updates.ts)

1. In the Pi view, open **Settings → Model providers → Add provider** (`设置 → 模型上游 → 新增上游`).
2. Enter a provider name, your xAI API key, and the base URL `https://api.x.ai/v1`. Select the **Responses** protocol for `grok-4.7` and other Responses-capable models.
3. Choose **Fetch model list** (`读取模型列表`) to discover the model IDs available at that endpoint, select one, and click **Save provider** (`保存上游`). Pick the saved route in any session or set it as default for new conversations. [Provider settings UI](web/ProviderSettings.tsx)

### Try the provider tests

After `npm ci`, run this command from the repository root. It needs no API key.

```sh
node --import tsx --test tests/model-discovery.test.ts tests/providers.test.ts tests/request-compat.test.ts
```

The tests use a loopback HTTP upstream and temporary configuration. They check that model discovery handles duplicate IDs, that a stored key stays with its configured destination, and that a session can switch models without losing its saved reasoning preference. The pinned Grok fixture checks the four effort choices offered for its model. These tests exercise the client and its request settings. A live inference request requires your own endpoint and credentials.

## How sessions behave

- **Reconnect after losing signal.** The browser resumes the event stream from a checkpoint. If the checkpoint is outside the available history, the host requests a fresh snapshot. The browser recovery suite checks that reconnecting does not resend a prompt. [Transport tests](tests/connection-transport.test.ts) · [Browser recovery scenario](scripts/connection-recovery-e2e.ts)
- **Run two sessions in one checkout.** Independent conversations can make progress concurrently. Sessions sharing the same native history are coordinated, and file or history maintenance takes an exclusive turn. [Session concurrency tests](tests/session-concurrency.test.ts)

The host lives in [server/](server/), shared types and protocols in [shared/](shared/), and the web interface in [web/](web/). Run `npm test` for the regression suite. On macOS, `npm run install:mac` installs a user-level startup service after a build. The optional [Tauri desktop shell](src-tauri/) also requires Rust and the macOS developer tools.

## License

Project code is available under the [MIT License](LICENSE). Bundled fonts retain the licenses in [web/fonts/](web/fonts/).
