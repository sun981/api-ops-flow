---
title: LLM Wiki Schema & Maintenance Guide
type: meta
updated: 2026-11-25
---

# LLM Wiki Schema (`docs/wiki/`)

This directory is a **living LLM-maintained knowledge base** for **API Ops Flow** (inspired by Karpathy's LLM Wiki workflow). Instead of re-scanning the entire codebase from scratch on every task, both AI agents and human engineers read `index.md` first, jump directly to relevant subsystem pages, and update affected pages whenever code or invariants change.

---

## Directory Layout

```text
docs/wiki/
├── SCHEMA.md          # This file — conventions and workflows for maintaining the wiki
├── index.md           # Master catalog (one-line summaries + source file map)
├── log.md             # Append-only chronological history of updates & audits
├── concepts/          # Cross-cutting mechanics (expressions, execution, security)
├── architecture/      # Concrete technical references (nodes, DB, API/MCP, frontend)
└── decisions/         # Architecture Decision Records (ADRs) — the "why"
```

---

## Three Core Workflows

### 1. Query (Before Coding or Answering Questions)
1. Start at [index.md](./index.md) to locate the 1–3 pages relevant to the task.
2. Read those pages + verify exact line-level details in the listed `source_files` before editing code.
3. Never treat wiki prose as higher authority than live code if a discrepancy is found — fix the wiki page to match reality.

### 2. Ingest / Update (After Code or Architecture Changes)
Whenever you add a node type, modify execution/expression behavior, add API/MCP routes, change DB tables, or alter security guardrails:
1. Update the affected wiki page(s) in `docs/wiki/` and bump their `updated: YYYY-MM-DD` frontmatter.
2. If you added a new architectural decision or trade-off, append a concise entry to [decisions/adr-log.md](./decisions/adr-log.md).
3. If you added or renamed a page, update both [index.md](./index.md) and root [llms.txt](../../llms.txt).
4. Append a dated entry to [log.md](./log.md) summarizing what changed and which pages were updated.

### 3. Lint (Periodic Health Check)
When auditing the wiki, check for:
- **Stale references:** File paths, endpoints, schemas, or symbols that moved or changed in source code.
- **Orphan pages:** Pages inside `docs/wiki/` missing from `index.md`.
- **Contradictions:** Conflicts between `AGENTS.md`, `docs/wiki/`, and actual code in `packages/shared` or `apps/*`.
- **Missing ADRs:** Significant design changes not captured in `decisions/adr-log.md`.

---

## Page Format Conventions

Every knowledge page should begin with minimal YAML frontmatter:

```yaml
---
title: Page Title
type: concept | architecture | decision | meta
updated: YYYY-MM-DD
source_files:
  - packages/shared/src/...
  - apps/backend/src/...
---
```

- **Cross-link** related pages using relative Markdown links (e.g., `[Expressions & Chaining](./concepts/expressions-and-chaining.md)` from `docs/wiki/`, or `../concepts/...` from a subdirectory) so links work cleanly in GitHub, VS Code, Obsidian, and AI agents.
- **Stay factual & concise:** Document real contracts, invariants, data shapes, and edge cases verified from source code — never invent behavior.
- **Never write secrets:** Never include real API keys, tokens, or production credentials in wiki pages.
