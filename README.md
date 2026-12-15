# AgentSync

AgentSync syncs your project's **instructions, skill folders, and selected settings** across Codex, Claude Code, and OpenCode. Store a profile in Git, preview its exact changes, then apply it locally. Switch between profiles without silently overwriting native customizations.

AgentSync is not a package registry. [AgentHub](https://github.com/raotjin/agenthub) finds and installs skills; AgentSync makes the rest of the project setup reproducible. It never prompts or runs an agent. No account, telemetry, daemon, or hosted sync is required.

## Try it

Requires Node.js 22+ and npm. Install from the GitHub repository (authenticate Git if needed):

```sh
git clone --branch v0.1.0 https://github.com/raotjin/agentsync.git
cd agentsync
npm ci
npm install -g .
```

In a project you own:

```sh
agentsync init
agentsync plan --json
agentsync apply --expect PLAN_ID
agentsync status
```

Replace `PLAN_ID` with the `id` from that preview. The CLI rejects an old ID if relevant inputs, reviewed target changes or ownership differ. Use `--root DIR` to run for an existing directory other than the detected project. AgentSync finds the nearest configured folder up to the nearest Git root.

Edit `.agentsync/instructions/default.md` and `.agentsync/profiles/default.json`, and commit the source folder `.agentsync/`. For a managed skill, put the entire skill directory at `.agentsync/skills/NAME/`, then add `"NAME"` to the profile's `skills` array. Put additional profiles under `profiles/NAME.json`. No agents are launched during sync.

```json
{
  "schema": 1,
  "targets": ["codex", "claude", "opencode"],
  "instructions": "instructions/default.md",
  "skills": [],
  "settings": { "codex": { "model_reasoning_effort": "high" } }
}
```

Use `null` for no shared instructions. A profile still needs explicit targets. Select `--profile NAME` in both the preview and apply commands to switch profiles. If the switch removes existing managed content, preview again with `--prune` and apply with that same flag and the new ID. Without `--profile`, commands use the last applied profile or `default`.

## Import your existing setup

Capture is deliberately explicit, project-scoped, and preview-only by default:

```sh
agentsync capture claude instructions
agentsync capture claude instructions --apply
agentsync capture codex settings --apply
agentsync capture opencode skill review-notes --apply
```

Instructions and allowlisted settings are copied to `.agentsync/captured/` for review. Move instruction text into `instructions/` or copy individual settings into a profile; capture does not change the active profile. Captured skills go under `skills/NAME/`. Add the name to the profile yourself. If a target already contains an identical native skill, AgentSync leaves it alone and does not take ownership. Conflicting unmanaged skills require you to move them aside or choose a different target. Don’t point another deployment manager at the same managed destination.

Review captured instructions and bundled files before committing them. AgentSync does not scan for every possible kind of secret. It never reads global agent configuration or imports arbitrary native settings.

## Commands and recovery

| Command | Behavior |
|---|---|
| `init` | Scaffold a default profile and instructions in a clean project. |
| `plan [--profile NAME] [--prune]` | Preview file changes and a deterministic plan ID. No writes. |
| `apply --expect PLAN_ID [--profile NAME] [--prune]` | Apply that exact reviewed plan. |
| `status [--profile NAME] [--prune]` | Report the active profile, drift or conflicts, and whether the selected profile is in sync. |
| `capture AGENT instructions\|settings\|skill [NAME] [--apply]` | Preview or create new canonical source material from one native project. |
| `history` | List committed local operations and whether a journal is pending. |
| `rollback OPERATION_ID [--apply]` | Preview or restore a committed operation's exact file contents. Refuses later edits. |
| `recover` | Safely unwind an interrupted operation. Run from the original project after any writer lock expires (about 20 seconds). |

Use `--help` or `COMMAND --help` for syntax. `--json` emits `{"ok":true,"result":...}` or `{"ok":false,"error":{"code":N,"message":"..."}}`. Exit codes: **0** success, **2** input/usage/format error, **3** conflict/drift/stale plan/interruption, **4** unexpected I/O error.

AgentSync adds separate Markdown and TOML managed regions and edits only owned JSONC keys. Manual content outside those areas is retained. It refuses to modify managed content that was edited locally; back up your changes and restore the managed version, or make the change in the canonical profile instead. Directory packages preserve file bytes and paths; empty directories and operating-system permission bits are not synchronized. Pruning can leave empty directories or JSON config shells. Use the profile files rather than checking in generated native skills unless intentionally keeping identical copies unmanaged.

Ownership, history and recovery journals live under `~/.agentsync/workspaces/` (override with `AGENTSYNC_HOME` for tests). They can contain exact pre-change bytes of local native files. Keep this directory private; do not commit or share it. The project write lock is temporary and ignored by Git. Recovery verifies observed values before restoring; rollback refuses to overwrite a file that has changed since the selected operation. Writes use same-directory staged replacement and a local journal, not a simultaneous multi-file filesystem commit. Power-loss durability, shared network drives, and concurrent edits from uncooperative processes are not guaranteed.

## Compatibility and scope

| Agent | Project instructions | Skill directory | Config and allowlist |
|---|---|---|---|
| Codex | `AGENTS.md` | `.agents/skills` | `.codex/config.toml`: `model`, `model_reasoning_effort` |
| Claude Code | `CLAUDE.md` | `.claude/skills` | `.claude/settings.json`: `model` |
| OpenCode V2 | `AGENTS.md` (same file as Codex) | `.opencode/skills` | Existing `opencode.json` or `opencode.jsonc` (new files default to JSONC): `model` |

Sources: [Codex project configuration](https://learn.chatgpt.com/docs/config-file/config-advanced), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Claude settings](https://code.claude.com/docs/en/settings), [Claude skills](https://code.claude.com/docs/en/skills), [OpenCode config](https://opencode.ai/docs/config/), [OpenCode instructions](https://opencode.ai/docs/instructions/), and [OpenCode skills](https://opencode.ai/docs/skills/). Codex only loads project config for trusted projects. Native settings, nested roots, agent availability, and permissions can change precedence or visibility. AgentSync does not change trust or verify model entitlements. Configuration values are not translated between providers; use an actual model available to each agent. Reopen or refresh the agent if it does not pick up a change in a running session.

No write to user-wide files, no secrets manager, no permission or approval policy translation, no MCP setup, no hook installation or execution, and no background two-way syncing. This release's compatibility checks verify native-layout files via isolated fixtures; they do not prove that every agent runtime will load them on every OS.

See the [full product idea](docs/PRODUCT.md) and [implementation prompt](docs/BUILD_PROMPT.md).

## Development

```sh
npm ci
npm run check
npm test
npm run pack:smoke
```

CI runs on Node 22 on Windows, macOS and Linux. The CLI and packaging tests don't run the target agents or work on a real project.
