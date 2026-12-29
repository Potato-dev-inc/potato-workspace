<div align="center">

# Potato Workspace

**Run your AI coding agents side by side, in one window.**

[Download for Windows](https://github.com/Potato-dev-inc/potato-workspace/releases/latest) · [What's new](CHANGELOG.md) · [Report a problem](https://github.com/Potato-dev-inc/potato-workspace/issues)

</div>

---

Potato Workspace is a free, open source Windows app for people who use more than one AI coding agent. Open Claude Code, Codex, Cursor and OpenCode next to each other, give each one a task, and see at a glance who is working, who is done and who needs you.

It doesn't replace your agents. They run on your PC with your own accounts, and they write the code.

> **This is a beta.** Expect rough edges, and please report what you find.

## What you get

- **All your agents in one place.** Each agent gets its own chat, with its history, its file changes and a title from your first request.
- **Agents that help each other.** One agent can hand work to another and get the result back, for example a second opinion or a review. You can watch the helper work.
- **You stay in charge.** Questions and permission requests come to you as cards. You choose how much each agent may do without asking.
- **Room to work in parallel.** Give an agent a separate copy of your project, then keep or throw away what it made. If two chats change the same file, you get a warning.
- **Undo.** Take back an agent's last turn, or go back to an earlier save point.
- **Usage at a glance.** See how much of each plan is left and when it resets.
- **Your phone.** Pair it to follow your agents and answer them while you're away from the PC.
- **A built-in browser.** Agents can open and click through the web app they are building.
- **English and Traditional Chinese.**

## Install

You need Windows (64-bit) and at least one coding agent. The app can help you install one.

1. Download the `.msi` from the [latest release](https://github.com/Potato-dev-inc/potato-workspace/releases/latest) and run it. The installer isn't signed yet, so Windows may warn you: click **More info**, then **Run anyway**. To check the file first, compare it with the `.sha256` file on the same page.
2. Open Potato Workspace and pick your agents. If one is missing, its **Install** button shows you the steps.
3. Choose a project folder and give your first agent a task.

The app tells you when there is an update.

## Agents

**Fully supported:** Claude Code, Codex, Cursor, OpenCode and Kilo.

**Basic support**, from the Agent Store inside the app: Aider, Auggie, Cline, Continue, Copilot, Crush, Droid, Gemini, Goose, Kimi, Kiro, Mistral Vibe, Qwen and more.

## Use it from another agent

Agents you start inside Potato Workspace can already call each other. An agent running somewhere else, such as Claude Code in your own terminal, can do it too: open **Settings**, search for **Let agents ask each other for help** and add it to the agents you use. You can undo it there. Keep the app open while you use it.

The connection is an MCP server. These are the tools agents use most:

| Tool | What it does |
|---|---|
| `quick_ask` | Ask another agent a small question |
| `run_agent` | Start an agent on a task and get its result |
| `wait_agents` | Wait for agents that are still working |
| `followup_task` | Give the same agent its next task |
| `review_worktree` | Look at, merge or throw away work done in a separate copy |

More for agents and developers: [orchestrator guide](docs/orchestrator/README.md).

## Good to know

- Your agents talk to their own companies (Anthropic, OpenAI and so on) and use your plan or API key, as they do without this app.
- Pairing a phone starts only when you press **Show code**. The phone then connects through a Cloudflare tunnel.

## Build from source

You need Windows, Node.js 22 or newer, [Rust](https://rustup.rs) 1.96 or newer, and the Visual Studio C++ build tools.

```bash
npm install
npm run dev
```

Before you send a change:

```bash
npm run typecheck
npm test
```

| Folder | What's in it |
|---|---|
| `packages/app` | The desktop app: Rust and Tauri, with a React and TypeScript interface |
| `packages/mcp-server` | The MCP server that other agents connect to |
| `packages/cli` | The command line tool |
| `packages/shared` | Code the other packages share |
| `relay` | The optional relay server |

Start with the [developer guide](docs/wiki/developing.md) and [CONTRIBUTING.md](CONTRIBUTING.md). Some of these docs still say "Puppet Master", the app's old name.

## License

MIT, see [LICENSE](LICENSE). The relay server in `relay/server` and `relay/worker` isn't covered yet: its licence is still being decided.
