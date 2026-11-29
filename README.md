# Poh-company

**Personal Multi-Agent AI Automation Platform with an Interactive 2.5D Pixel-Art Isometric Office.**  
Turn a single prompt into a 9-agent autonomous software engineering workflow — watched, controlled, and explored live inside a real-time multiplayer PixiJS v8 studio.

![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111827)
![PixiJS](https://img.shields.io/badge/PixiJS-v8-E72264?logo=pixijs&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?logo=tailwindcss&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=nodedotjs&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Realtime-3ECF8E?logo=supabase&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-Visual%20QA-2EAD33?logo=playwright&logoColor=white)
![Ollama](https://img.shields.io/badge/Ollama-Local%20LLM-111827?logo=ollama&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-Free--Tier%20LLM-F55036)
![pnpm](https://img.shields.io/badge/pnpm-Workspace-F69220?logo=pnpm&logoColor=white)

---

## Overview

`Poh-company` decouples a cloud-hosted interactive web control room (`apps/web`) from a headless local execution worker (`apps/worker`) connected through **Supabase Cloud** (`PostgreSQL + RLS`, `Storage`, and `Realtime`).

1. **Queue from Anywhere:** Describe a new project or revision from the web dashboard (desktop or mobile) — even while your local worker is offline.
2. **Autonomous 9-Agent Local Execution:** When your local worker is online, it claims queued tasks in FIFO order, routes each specialist role across **Gemini / Groq / local Ollama**, writes code inside a strict filesystem sandbox, runs whitelisted builds/tests, captures **1440px & 390px Playwright WebP** visual QA screenshots, and opens a GitHub Pull Request automatically.
3. **Living 2.5D Office Broadcast:** Every handoff, build check, alert, and completion streams live into an isometric PixiJS v8 office where employees walk corridors, pass through automatic glass doors, take coffee breaks, and celebrate finished builds — while you and invited visitors can walk around together in real time.

## Preview

> _Add your own workspace captures under `docs/screenshots/` and uncomment the gallery table below to showcase live visuals directly on GitHub._

<!--
| Software House Base | Dashboard & Company Hub | Visual Workflow Editor |
| :---: | :---: | :---: |
| ![Software House Office](docs/screenshots/office-software-house.png) | ![Dashboard](docs/screenshots/dashboard.png) | ![Workflow Editor](docs/screenshots/workflow-editor.png) |
-->

---

## Key Features

### Multi-Agent Software House Pipeline (9 Specialist Roles)
- **9 Grandmaster Specialist Roles:** `CEO / Manager`, `PM / BA`, `System Architect`, `UI/UX Designer`, `Frontend Dev`, `Backend Dev`, `QA / Test Engineer`, `Visual Reviewer`, and `DevOps / Release` — plus a reusable **Agent Pool** to add or customize roles without code changes.
- **Resilient Hybrid LLM Router:** Routes per role across Google Gemini Free Tier, Groq Free Tier, and local Ollama with automatic `429` cooldown tracking, cross-provider fallback, and zero-key offline Ollama operation.
- **Self-Healing Execution & Guardrails:** Sandboxed file access, whitelisted terminal commands, isolated dev-server port pool (`4100–4199`) with guaranteed auto-kill, progress-aware loop ceiling (`auto-pause` + resume), crash recovery, and Playwright desktop/mobile (`1440px` / `390px`) WebP screenshot rotation.
- **Hybrid GitHub Release & Safe Cleanup:** Supports both **New Repo** (`auto_create`) and **Existing Repo** (`single_repo`) PR workflows per project, nested local workspaces (`<WORKSPACE_ROOT>/<company-slug>/<project-slug>`), and typed-confirmation permanent project deletion.

### Interactive 2.5D Pixel-Art Office (PixiJS v8)
- **Zoned 9-Department Floorplan:** `12×10` isometric office featuring a glass-walled CEO executive suite with 3-frame proximity-triggered automatic sliding doors, corridor pathfinding, and department props (Kanban, Wireframe, and Blueprint boards, server racks, coffee station, water coolers, and entrance mailbox).
- **3 Live-Swappable Base Themes:** Instant in-place texture swapping across **Software House**, **Cyberpunk Lab**, and **Cozy Loft** without resetting camera state or interrupting animations.
- **Living Office Atmosphere:** Real-time `Auto / Day / Night` ambient lighting, autonomous idle coffee/water breaks, live pixel speech bubbles from agent handoffs, ambient FX (blinking server LEDs, coffee steam, monitor glow, `task:done` confetti), **Auto-Director Camera** (`Follow Action`), and a container-responsive **Slim Pipeline Progress Bar**.

### Zero-External-Assets Procedural Pipeline
- **Procedural 16-bit Pixel Art (`assets:pixel`):** Pure Node.js generator synthesizing **140 PNG sprites** (`nearest` scale mode) — zoned floors, walls, glass partitions, 3-frame doors, desks, props, mailbox, 9 character classes (4 poses each), 4 randomized visitor skins, and FX bubbles.
- **Procedural 16-bit PCM Audio (`assets:audio`):** Pure Node.js synthesizer producing **62 `.wav` files** — theme-matched SFX cues (`door`, `handoff`, `task`, `footstep:wood/tile`, `warp:in/out`, `mailbox:send`), Web Audio synth fallback, and **3 bar-aligned seamless-loop BGM tracks** (`Studio Focus`, `Neon Nightshift`, `Warm Coffee Loft`).
- **Procedural Brand Kit (`assets:brand`):** Generates favicon (`.svg`/`.ico`), Apple Touch icon, PWA icons (`192px`/`512px`), and `1200×630` Open Graph share card.

### Playable Character Control, Mobile Touch & Live Multiplayer
- **Universal Character Controller:** Take direct control of any AI employee (Owner) or explore automatically as a randomized Visitor avatar using `WASD` / Arrow keys or Click/Tap-to-Move (2D Grid BFS + axis-separated collision sliding). AI employees automatically walk back to their desks (`Auto-Recall`) if real work arrives.
- **Proximity `[E]` Interactions:** Grab Coffee (`+45%` speed) or Water (`+25%` speed) buffs, inspect live Kanban/Wireframe/Blueprint summaries, greet coworkers with role-specific reactions, and open the interactive entrance **Office Mailbox**.
- **Mobile-First Touch Controls:** Auto-detected touch-only **Floating Dynamic 360° Virtual Joystick** (hidden when idle, spawns at touch origin on drag), **2-Finger Focal-Point Pinch-to-Zoom** in both Overview and Follow modes, and a contextual **Mobile Tap-to-Interact** button.
- **RAM-Only Live Multiplayer Presence & Quick Emotes:** Dedicated Supabase Realtime channel (`presence:company:<id>`) with `90ms` throttled movement broadcasts, smooth exponential interpolation, synchronized Warp-In/Warp-Out beams, shared CEO glass-door triggers, Owner AI-control visibility, and **5 Procedural Pixel Quick Emotes** (`wave`, `thumbs_up`, `coffee`, `fire`, `heart`).

### Owner vs. Visitor Access Control
- **Database-Enforced RBAC:** PostgreSQL Row-Level Security (`public.is_owner()` & `public.get_my_role()`) grants the Owner full control while allowing any authenticated guest to visit in strict **Read-Only Visitor Mode**.
- **Showcase Sync & Visitor Mailbox:** Visitors automatically receive the Owner's live base theme, lighting mode, and BGM selection (while keeping local mute independent), warp into the office with a randomized guest avatar, and can drop Suggestions, Ideas, or Greetings into the Realtime **Office Mailbox**.

### Workspace UX
- **Resizable & Collapsible Split Screen:** Drag divider (`col-resize`), snap-to-collapse, double-click reset, and `Ctrl+B` toggle persisted in `localStorage`.
- **Resizable Multi-Line Prompt Composer:** Drag vertically up to **50%** of Feed height (or 1-click toggle), persisted across sends/reloads, with `Shift+Enter` newlines, IME composition safety, smart text-reflow auto-expand, manual shrink override, and automatic Feed stick-to-bottom preservation.
- **Visual Workflow Editor & Command Palette:** Interactive `@xyflow/react` + Dagre graph editor for customizing agent routing, plus a keyboard-first `Ctrl+K` Command Palette.

---

## System Architecture

```mermaid
flowchart LR
  subgraph Client["Web Client (apps/web · React 19 + PixiJS v8 · Vercel)"]
    UI["Dashboard · Feed · Preview · Workflow Editor"]
    Office["2.5D PixiJS Office · Touch Controls · Presence"]
  end

  subgraph Cloud["Supabase Cloud"]
    Auth["Auth + RLS (Owner vs Visitor)"]
    DB["PostgreSQL (Projects · Agents · Mailbox · Showcase)"]
    Storage["Storage Bucket (WebP Visual QA)"]
    RT["Realtime (Broadcast · Presence · Postgres Changes)"]
  end

  subgraph Worker["Local Headless Worker (apps/worker · Node.js)"]
    Orch["FIFO Orchestrator · Crash Recovery · 9 Agents"]
    LLM["Hybrid LLM Router (Gemini / Groq / Ollama)"]
    Tools["File Sandbox · Whitelisted Shell · Playwright · Git CLI"]
  end

  GH["GitHub Repository (Auto Branch & PR)"]

  UI <-->|"Anon Key + RLS"| Auth
  UI <-->|"Queries & Realtime"| DB
  UI <-->|"Read WebP Previews"| Storage
  Office <-->|"Broadcast & Presence (RAM)"| RT

  Orch <-->|"Service Role Key"| DB
  Orch -->|"Upload WebP"| Storage
  Orch -->|"Agent Status & Handoffs"| RT
  Orch --> LLM
  Orch --> Tools
  Tools -->|"Push Branch & Open PR"| GH
```

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript 5.8 (strict), Vite 6, Tailwind CSS v4, React Router v7, Lucide Icons |
| **2D Graphics & Workflow UI** | PixiJS v8 (WebGL/Canvas pixel renderer), `@xyflow/react`, `@dagrejs/dagre` |
| **Backend & Realtime** | Supabase (`@supabase/supabase-js`, PostgreSQL, Row-Level Security, Storage, Realtime Broadcast & Presence) |
| **Local Worker & AI** | Node.js `>=20`, `tsx`, Hybrid LLM Router (Google Gemini Free Tier, Groq API, Local Ollama) |
| **Visual QA & Git Automation** | Playwright (Chromium headless), `sharp` (PNG → WebP), `simple-git`, `@octokit/rest` |
| **Procedural Assets** | Pure Node.js PNG pixel generator (`assets:pixel`, `assets:brand`) & 16-bit PCM WAV synthesizer (`assets:audio`) |
| **Monorepo Tooling** | `pnpm` Workspaces (`pnpm@11.9.0`), Shared Pure-TS Contracts (`@poh-company/shared`), Node Built-in Test Runner |

---

## Monorepo Structure

```text
poh-company/
├── apps/
│   ├── web/                          # React + PixiJS v8 web control room (@poh-company/web)
│   │   ├── public/assets/
│   │   │   ├── office/               # 140 procedural pixel PNGs across 3 themes + visitors + fx
│   │   │   └── audio/                # 62 procedural 16-bit PCM WAVs (3 SFX themes + 3 BGM loops)
│   │   ├── scripts/                  # generate-pixel-assets.mjs, generate-pixel-audio.mjs, generate-brand-assets.mjs
│   │   └── src/
│   │       ├── components/           # Shared layout (AppTopbar, BrandLogo, SplitScreenShell) & UI primitives
│   │       ├── core/                 # supabase-client.ts, event-bus.ts, company-realtime-bridge.ts
│   │       ├── pages/                # Login, Dashboard, CompanyRoom, Settings
│   │       └── features/             # agent-pool, auth, chat-feed, command-bar, dashboard, node-editor,
│   │                                 # office-canvas, presence, preview-panel, showcase, sound-fx,
│   │                                 # visitor-mailbox, workers
│   └── worker/                       # Headless local AI execution daemon (@poh-company/worker)
│       └── src/
│           ├── agents/               # 9 specialist *.agent.ts + role-mastery.ts + self-heal-helper.ts
│           ├── config/               # Environment validation & worker configuration
│           ├── core/                 # Supabase service-role client & worker heartbeat
│           ├── engine/               # Orchestrator, crash recovery, hybrid context, pause controller, realtime bridge
│           ├── extensions/           # Discord webhook notifier & preview tunnel interface
│           ├── llm/                  # ModelRouter, RateLimiter, Gemini/Groq/Ollama clients
│           └── tools/                # FileSandbox, TerminalWhitelist, ProcessManager, PlaywrightQA, StorageCleaner, Git/GitHub PR
├── packages/
│   └── shared/                       # Pure TS types & constants (@poh-company/shared)
│       └── src/
│           ├── constants/            # terminal-whitelist.ts, port-range.ts
│           └── types/                # company.ts, agent.ts, task.ts, realtime.ts, visitor.ts, presence.ts
├── supabase/
│   ├── migrations/                   # 01_initial_schema .. 07_visitor_mode_and_mailbox
│   └── seed.sql                      # Idempotent seed for default Software House & 9 specialist agents
├── docs/
│   ├── ARCHITECTURE_RULES.md         # Monorepo architecture & engineering guardrails
│   ├── LOCAL_DEV_COMMANDS.md         # Local dev & Ollama quick reference
│   └── PROGRESS.md                   # Complete phase-by-phase build log
├── package.json
└── pnpm-workspace.yaml
```

---

## Getting Started

### Prerequisites
- **Node.js** `>= 20.0.0`
- **pnpm** `>= 9.0.0` (`packageManager: pnpm@11.9.0`)
- A **Supabase** project (with Google OAuth or Email Auth enabled)
- At least one **LLM provider**: local **Ollama** (recommended for free offline runs), **Google AI Studio (Gemini)** key, and/or **Groq** key
- *(Optional)* **GitHub Personal Access Token** (`repo` scope) for automated branch pushes and Pull Requests

### 1. Clone & Install

```bash
git clone https://github.com/<your-username>/poh-company.git
cd poh-company
pnpm install
```

### 2. Database & Migrations

Apply the SQL migrations in `supabase/migrations/` in order via Supabase CLI or the Supabase SQL Editor, then run `supabase/seed.sql`:

1. `20261127171356_01_initial_schema.sql`
2. `20261127171418_02_rls_and_storage.sql`
3. `20261127171532_03_harden_is_owner.sql` _(update the owner email inside `public.is_owner()` to your own account, e.g., `owner@example.com`)_
4. `20261128132228_04_project_github_repo_options.sql`
5. `20261128140215_05_tune_agent_prompts.sql`
6. `20261128232000_06_grandmaster_agent_prompts.sql`
7. `20261129161000_07_visitor_mode_and_mailbox.sql`
8. `supabase/seed.sql`

### 3. Environment Variables

> **Security Note:** Never expose `SUPABASE_SERVICE_ROLE_KEY`, `GITHUB_TOKEN`, or LLM API keys inside `apps/web/`. Keep all secrets strictly in `apps/worker/.env` (git-ignored).

#### Web Control Room (`apps/web/.env.local` — copy from `apps/web/.env.example`)

| Variable | Required | Example / Description |
| :--- | :---: | :--- |
| `VITE_SUPABASE_URL` | Yes | `https://your-project-ref.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | Yes | `your-supabase-anon-key-here` (RLS-protected public key) |
| `VITE_SITE_URL` | No | `https://your-domain.vercel.app` (used for Open Graph meta URLs; auto-detects Vercel URLs) |

#### Local Headless Worker (`apps/worker/.env` — copy from `apps/worker/.env.example`)

| Variable | Required | Example / Description |
| :--- | :---: | :--- |
| `SUPABASE_URL` | Yes | `https://your-project-ref.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | `your-service-role-key-here` (backend only) |
| `WORKER_ID` / `WORKER_NAME` | No | `local-pc-01` / `Local Worker` |
| `WORKSPACE_ROOT` / `WORKSPACE_LAYOUT` | No | `./workspaces` (or `D:\poh-company`), `nested` (default) or `flat` |
| `OLLAMA_BASE_URL` | No | `http://127.0.0.1:11434` (auto-discovers installed local models) |
| `GEMINI_API_KEY` / `GROQ_API_KEY` | No | Free-tier cloud API keys (optional; runs safely in Ollama-only mode) |
| `GEMINI_*_MODEL` / `GROQ_DEFAULT_MODEL` / `OLLAMA_*_MODEL` | No | Optional model ID overrides for seeded aliases |
| `GITHUB_TOKEN` | No | `<your-github-token>` (omit for Local Git-only mode) |
| `GITHUB_REPO_MODE` | No | `auto_create` (1 repo/project) or `single_repo` |
| `GITHUB_REPO_PREFIX` / `GITHUB_NEW_REPO_PRIVATE` | No | `poh-ai-` / `true` |
| `GITHUB_TARGET_OWNER` / `GITHUB_TARGET_REPO` / `GITHUB_BASE_BRANCH` | No | Target repo overrides (`main` default) |
| `DISCORD_WEBHOOK_URL` | No | Optional webhook for `task:done`, `agent:alert`, and `failed` alerts |
| `WORKER_MAX_CONCURRENCY` | No | `1` (range `1–3`) |

### 4. Generate Procedural Assets (Optional / Reproducible)

Pre-generated assets are already committed in `apps/web/public/assets/`. You can deterministically regenerate them anytime:

```bash
pnpm --filter @poh-company/web assets:pixel
pnpm --filter @poh-company/web assets:audio
pnpm --filter @poh-company/web assets:brand
```

### 5. Run Locally

```bash
# 1. Build shared TypeScript contracts
pnpm --filter @poh-company/shared build

# 2. Install Playwright Chromium once (for Visual Reviewer screenshots)
pnpm --filter @poh-company/worker playwright:install

# 3. Start the Web Control Room (http://localhost:5173)
pnpm --filter @poh-company/web dev

# 4. In a second terminal, start the Local Headless Worker
pnpm --filter @poh-company/worker dev
```

---

## Controls & Shortcuts Reference

### Desktop Controls

| Input / Shortcut | Context | Action |
| :--- | :--- | :--- |
| `Ctrl + K` / `Cmd + K` | Company Room | Open / close Mini Command Palette |
| `Ctrl + B` / `Cmd + B` | Company Room | Collapse / expand right Feed & Preview panel |
| `M` | Company Room (not typing) | Toggle master audio mute/unmute |
| `1` – `9` | Overview Mode | Focus camera & open inspector for pipeline agent 1–9 |
| `Mouse Drag` / `Wheel` | Office Canvas | Pan camera / zoom around cursor |
| `Click Agent` | Overview Mode | Zoom into agent & open Agent Inspector |
| `WASD` / `Arrow Keys` / `Click Floor` | Control Mode (Owner & Visitor) | Walk around the office with obstacle sliding & BFS pathfinding |
| `E` | Control Mode (near target) | Interact with Coffee, Water, Boards, Coworkers, or Office Mailbox |
| `1` – `5` | Control Mode (not typing) | Trigger Pixel Quick Emotes (`Wave`, `Nice!`, `Coffee`, `On Fire`, `Love`) |
| `Esc` | Control Mode (Owner) / Modals | Return agent to desk (Owner) or close open modal/inspector |
| `Enter` / `Shift + Enter` | Prompt Composer | Submit prompt (IME-safe) / insert new line |
| `Drag` / `Double-Click` Divider | Split Pane & Prompt Handle | Resize panel or prompt (up to 50% of Feed) / reset size |

### Mobile Touch Gestures

| Gesture | Context | Action |
| :--- | :--- | :--- |
| **1-Finger Drag** | Overview Mode | Pan camera smoothly across the office |
| **2-Finger Pinch / Spread** | Overview & Control Mode | Focal-point Pinch-to-Zoom (with 2-finger pan in Overview) |
| **1-Finger Short Tap** (`<= 10px`, `< 260ms`) | Control Mode | Tap-to-Move to floor point or open Office Mailbox |
| **1-Finger Drag** (`> 10px`) | Control Mode | Spawns Floating Dynamic 360° Virtual Joystick at touch origin (vanishes on release or 2nd finger) |
| **Tap Interact Pill** (bottom-right) | Control Mode (near target) | Contextual equivalent of keyboard `[E]` |

---

## Security & Permissions Matrix (`Owner` vs `Visitor`)

| Capability | Owner (`public.is_owner()`) | Visitor (`authenticated`) |
| :--- | :---: | :---: |
| **View Companies, Agents, Feed & Preview Screenshots** | Full Read/Write | Read-Only (`SELECT` via RLS) |
| **Queue Projects, Revisions, Pause / Resume / Delete** | Allowed | Hidden & Blocked by RLS |
| **Workflow Node Editor & Agent System Prompts** | Full Edit | Hidden (`system_prompt` masked in UI) |
| **Local Workers Telemetry & `/settings` Page** | Full Access | Hidden (`OwnerOnlyGuard` + RLS) |
| **Base Theme, Lighting & BGM Controls** | Full Control (synced live) | Auto-synced from Owner (local Mute free) |
| **Office Exploration & Interactions** | Control any AI Agent | Auto Warp-In with randomized Visitor Avatar |
| **Office Mailbox** | Live Inbox (Unread Badge, Mark Read, Delete) | Send Notes (`Suggestion` / `Idea` / `Greeting`) + view own notes |
| **Live Multiplayer Presence & Quick Emotes** | Full Realtime Sync (RAM-only) | Full Realtime Sync (RAM-only) |

---

## Development Scripts & Quality Gates

```bash
# Build shared contracts first
pnpm --filter @poh-company/shared build

# Typecheck all workspace packages (strict, zero `any`)
pnpm -r typecheck

# Production build across shared, web, and worker
pnpm -r build

# Run full worker unit & integration test suite (62 tests)
pnpm --filter @poh-company/worker test

# Clean build artifacts across all packages
pnpm clean
```

---

## Documentation & Architecture Links

- [Architecture Rules & AI Guardrails](docs/ARCHITECTURE_RULES.md) — Monorepo boundaries, database schema, tool permissions, and coding standards
- [Local Development Commands](docs/LOCAL_DEV_COMMANDS.md) — Quick-start commands for local execution and Ollama setup
- [Project Progress Log](docs/PROGRESS.md) — Detailed milestone-by-milestone engineering log across Phases 1–5
- [Office Pixel Art Assets Guide](apps/web/public/assets/office/README.md) — Dimensions, anchors, theme manifests, and drop-in replacement guide
- [Procedural Audio & BGM Guide](apps/web/public/assets/audio/README.md) — SFX cue catalog, BGM loop specs, and custom WAV instructions
