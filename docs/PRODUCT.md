# AgentSync product brief

## Purpose

AgentSync makes a repository's agent setup reproducible. Change the team's guidance once, choose the review or build profile, see exactly what each agent will receive, and apply it locally. AgentHub answers “which skill should I install and where did it come from?” AgentSync answers “what setup should everyone in this checkout use now?” A skill already used by AgentHub can be captured explicitly as a source; AgentSync does not adopt or fight other managers' deployments.

## Users and journeys

- A solo developer switches between tools without maintaining two copies of project instructions or three versions of the same skill.
- A maintainer commits named profiles to standardize a team's baseline and optional agent-specific preferences. A second checkout can preview and apply the same profile without an AgentSync account.
- A reviewer checks what's generated, how it differs from the baseline, and which local changes prevent a safe sync. A maintainer rolls back an unwanted apply without overwriting later edits.

## Product model

A profile is ordinary versioned JSON plus one Markdown source, selected local skill folders, and a typed settings map per target. Native files remain first-class: Codex and OpenCode share the project AGENTS.md, Claude Code gets its CLAUDE.md, and each adapter writes its own skill folders and configuration. Files are copied, not symlinked. Markdown and TOML use managed regions; JSON/JSONC uses per-key edits. A plan labels conflicts and lists files to create, edit, or remove without exposing their contents. An operator applies the preview's exact ID. An explicit prune switch accompanies removal of a managed part. Capturing a selected current instruction file, skill, or supported settings creates a new canonical source for review, not a background two-way sync.

## Release boundaries

- **0.1:** Project-only CLI, named version-controlled profiles, capture, deterministic plan/apply, status, local history, rollback and crash recovery. Project docs, schemas by example, CI, no server or telemetry.
- **Next:** Read-only comparison UI with source and native diffs, source review before capture, reusable team presets, optional pull-request checks, and an AgentHub bridge based on verified local skill sources. These are not shipped.
- **Later:** Desktop permission UI, opt-in file watching in report-only mode, signed shared presets and multi-project profiles. Review or policy approval remains necessary for destructive updates. Do not copy secret-bearing configuration, broad tool grants, hooks, MCP launch definitions, or credentials between agents. Never infer equivalence for permission or trust settings.

## Decision and success criteria

Start with a CLI because configuration belongs in Git and needs a repeatable, automation-friendly contract. Use typed per-agent settings instead of a lossy generic translator. Success for 0.1 means the same shared instructions and skills can be applied across all three adapters, existing unmanaged edits survive, stale plans and drift fail safely, and an interrupted apply can be rolled back. Deliver the checks and compatibility limits alongside the tag.

## Trust, conflicts, and longer-term shape

A profile is a declaration, not a way to override an agent's safety or account policy. Launchers remain responsible for their own trust and permissions. An apply shows four cases: new content, an update to content AgentSync previously applied, identical content it does not own, or a conflict that blocks writes. The local journal and history are per checkout; sharing a profile does not share a developer's original native files.

Future UI: a profile switcher, a per-agent change inspector, a conflict queue that compares canonical and native versions, and a history view with rollback previews. A team admin could distribute public presets or private Git references; the first release instead inherits Git's ordinary review process. An opt-in CI report could detect stale configuration without automatically rewriting anyone's branch. Later high-risk features would require explicit design reviews, especially global scope, managed enterprise policies, and executable plugin configuration.

Adoption targets: a first sync can be previewed without reading a setup guide end to end; a second apply is a no-op; a conflict tells the operator what to fix; and teammates can reproduce the baseline without forwarding a home directory or credential.
