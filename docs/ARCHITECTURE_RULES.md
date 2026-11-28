# Poh-company — Architecture Rules & AI Guardrails

เอกสารฉบับนี้เป็นข้อกำหนดมาตรฐานกลางสำหรับวิศวกรและ AI Coding Agents ทุกคนที่พัฒนา **Poh-company (Multi-Company AI Platform)** ต้องปฏิบัติตามอย่างเคร่งครัด

---

## หมวด 1: Monorepo Directory Blueprint

โปรเจกต์ใช้ `pnpm` Workspace Monorepo แบบ **Thin End-to-End Skeleton** แบ่งขอบเขตโค้ดอย่างชัดเจน:

```text
poh-company/
├── .github/
│   ├── AGENTS.md                     # กติกาควบคุม AI Agents (ใช้ไฟล์นี้เพียงไฟล์เดียว)
│   └── workflows/
│       └── ci.yml                    # GitHub Actions CI (Automated Build Gate)
├── docs/
│   ├── ARCHITECTURE_RULES.md         # กติกาสถาปัตยกรรมกลาง 7 หมวด
│   ├── LOCAL_DEV_COMMANDS.md         # รวมคำสั่งรัน Local & Ollama Local
│   └── PROGRESS.md                   # สมุดความคืบหน้า 5 Milestones & 5 Phases
├── supabase/
│   ├── config.jsonc                  # Supabase CLI v3 project configuration (config.toml สำหรับ CLI v2)
│   ├── migrations/                   # SQL Migrations ทุกเวอร์ชัน (Schema, RLS, Storage)
│   └── seed.sql                      # ข้อมูลตั้งต้น Idempotent (บริษัท + พนักงาน 9 ตำแหน่ง)
├── packages/
│   └── shared/                       # @poh-company/shared (Pure TS Types & Constants)
│       └── src/
│           ├── index.ts
│           ├── types/
│           │   ├── company.ts
│           │   ├── agent.ts
│           │   ├── task.ts
│           │   └── realtime.ts
│           └── constants/
│               ├── terminal-whitelist.ts
│               └── port-range.ts
├── apps/
│   ├── web/                          # Next.js / React + PixiJS Office + @xyflow/react + Google Auth
│   └── worker/                       # Node.js Worker Daemon (Multi-Worker / VPS Ready)
│       └── src/
│           ├── engine/               # orchestrator.ts, crash-recovery.ts, realtime-bridge.ts
│           ├── extensions/           # notifier.interface.ts, discord-webhook.notifier.ts, preview-tunnel.interface.ts
│           ├── llm/                  # llm-router.ts, rate-limiter.ts, ollama-client.ts
│           ├── agents/               # *.agent.ts (9 ตำแหน่งตั้งต้น)
│           └── tools/                # *.tool.ts (Sandboxed tools)
├── workspaces/                       # (Git-ignored) พื้นที่ทำงานไฟล์โค้ดของโปรเจกต์ที่ Worker สร้าง
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── .gitignore
```

---

## หมวด 2: กฎ 1 ไฟล์ = 1 หน้าที่ (Single Responsibility) & Package Boundaries

1. **Single Responsibility Principle (SRP):** 1 ไฟล์รับผิดชอบ 1 หน้าที่ที่ชัดเจน ห้ามรวมหลาย Agent, หลาย Tool หรือหลาย Domain Model ไว้ในไฟล์เดียว
2. **Pure Shared Package:** `packages/shared` (`@poh-company/shared`) ต้องประกอบด้วย Pure TypeScript Types และ Constants เท่านั้น **ห้ามมี Runtime Dependency** ฝั่ง Node.js (`fs`, `child_process`, `path`) หรือฝั่ง Browser (`window`, `pixi.js`, `react`) เพื่อให้แชร์ได้ทั้ง `apps/web` และ `apps/worker`
3. **Strict App Isolation:**
   - `apps/web` ห้าม import โค้ดจาก `apps/worker` โดยตรง การสื่อสารทั้งหมดต้องผ่าน Supabase Database และ Supabase Realtime
   - `apps/worker` ห้าม import โค้ดจาก `apps/web` และต้องอ้างอิง Data Contracts ผ่าน `@poh-company/shared` เท่านั้น

---

## หมวด 3: Naming Conventions & TypeScript Strict Standards

1. **Package Manager:** ใช้ `pnpm` เท่านั้น ห้ามใช้ `npm` หรือ `yarn` และห้าม commit `package-lock.json` หรือ `yarn.lock`
2. **Naming Conventions:**
   - ไฟล์และโฟลเดอร์ทั่วไปใช้ `kebab-case` (เช่น `terminal-whitelist.ts`, `port-range.ts`)
   - ไฟล์ Agent ใช้รูปแบบ `*.agent.ts` (เช่น `ceo-manager.agent.ts`, `frontend-dev.agent.ts`)
   - ไฟล์ Tool ใช้รูปแบบ `*.tool.ts` (เช่น `file-sandbox.tool.ts`, `playwright-qa.tool.ts`)
   - ชื่อคอลัมน์ฐานข้อมูลและ JSON contract ใช้ `snake_case` ตรงตาม `@poh-company/shared`
3. **TypeScript Strict Mode:**
   - ทุกแพ็กเกจต้องสืบทอด `tsconfig.base.json` (`strict: true`, `noUncheckedIndexedAccess: true`, `isolatedModules: true`, `verbatimModuleSyntax: true`)
   - **ห้ามใช้ `any`** ในทุกไฟล์ ให้ใช้ `unknown`, Generic หรือ Union Type ที่ชัดเจนแทน
4. **Cross-Platform Compatibility:** โค้ดและสคริปต์ทุกตัวต้องทำงานได้ทั้ง Windows, macOS, Linux และ Docker (หลีกเลี่ยง shell command ที่ผูกกับ OS เดียว เช่น `rm -rf`)

---

## หมวด 4: Database 7 ตาราง & Tool Permission Mapping

### 4.1 โครงสร้างฐานข้อมูล 7 ตาราง (`public` schema)

| ลำดับ | ตาราง | หน้าที่หลัก |
| :---: | --- | --- |
| 1 | `workers` | เก็บสถานะ Worker (`online`/`offline`), โมเดล Ollama ที่มี และ heartbeat |
| 2 | `agents` | คลังพนักงานส่วนกลาง (Reusable Agent Pool) พร้อม prompt, model และสิทธิ์ tools |
| 3 | `companies` | ข้อมูลแต่ละบริษัทในเครือและ `workflow_graph` (React Flow nodes/edges) |
| 4 | `company_agents` | ผูกพนักงานจาก Pool เข้ากับบริษัทและพิกัดโต๊ะทำงาน `desk_position` |
| 5 | `projects` | งาน/โปรเจกต์ของแต่ละบริษัท เก็บสถานะ, node ปัจจุบัน, retry, branch, PR และ local port |
| 6 | `project_messages` | แชตฟีดสรุปการทำงานและ Handoff สั้นๆ ระหว่างพนักงาน |
| 7 | `project_screenshots` | เมทาดาทาภาพแคป WebP (`1440`/`390`) คุมเพดาน 4–6 ภาพ/โปรเจกต์ และหมดอายุ 7 วัน |

### 4.2 Tool Permission Mapping

สิทธิ์ใน `agents.allowed_tools` (`AgentToolKey`) ต้อง map ไปยังโมดูลฝั่ง `apps/worker` ดังนี้:

| `AgentToolKey` | โมดูลผู้รับผิดชอบ (`apps/worker/src/...`) |
| --- | --- |
| `route_next`, `update_status` | `engine/orchestrator.ts` |
| `read_file`, `write_md`, `write_sql`, `write_file` | `tools/file-sandbox.tool.ts` |
| `run_build`, `run_test`, `terminal_whitelist` | `tools/terminal-whitelist.tool.ts` |
| `process_manager` | `tools/process-manager.tool.ts` |
| `playwright_qa` | `tools/playwright-qa.tool.ts` |
| `upload_webp` | `tools/storage-cleaner.tool.ts` |
| `git_manager` | `tools/git-manager.tool.ts` |
| `github_pr` | `tools/github-pr.tool.ts` |

### 4.3 พนักงานตั้งต้น 9 ตำแหน่ง (Software House Template)

| `role_key` | ชื่อตำแหน่ง | Primary Model | Fallback Model | Allowed Tools |
| --- | --- | --- | --- | --- |
| `ceo_manager` | CEO / Manager | `gemini-flash` | `ollama/qwen` | `route_next`, `update_status` |
| `pm_ba` | PM / BA | `gemini-flash` | `groq` | `read_file`, `write_md` |
| `architect` | System Architect | `gemini-pro-free` | `ollama/coder` | `read_file`, `write_md`, `write_sql` |
| `ui_designer` | UI/UX Designer | `gemini-flash` | `groq` | `read_file`, `write_md` |
| `frontend_dev` | Frontend Dev | `gemini-flash` | `ollama/coder` | `read_file`, `write_file`, `run_build` |
| `backend_dev` | Backend Dev | `gemini-flash` | `ollama/coder` | `read_file`, `write_file`, `run_test` |
| `qa_engineer` | QA / Test Engineer | `groq` | `ollama/coder` | `process_manager`, `terminal_whitelist` |
| `visual_reviewer` | Visual Reviewer | `gemini-vision` | `dom_check_queue` | `playwright_qa`, `upload_webp` |
| `devops_release` | DevOps / Release | `groq` | `ollama/lightweight` | `git_manager`, `github_pr` |

---

## หมวด 5: Security & Anti-Loop Guardrails

1. **Owner-Only RLS:** เปิด RLS ครบทั้ง 7 ตารางและ Storage Bucket `project-screenshots` อนุญาตเฉพาะผู้ใช้ `authenticated` ที่ผ่าน `public.is_owner()` (Google Auth ของ Owner) และบล็อก `anon` 100% ส่วน `apps/worker` ใช้ `service_role` key ฝั่ง Backend เท่านั้น ห้ามส่งขึ้น Browser เด็ดขาด
2. **Zero Secret Commits:** ห้าม Hardcode หรือ Commit รหัสผ่านฐานข้อมูล, `service_role` key, API key หรือ Access Token ลงใน Repository โดยเด็ดขาด
3. **File Sandbox:** ทุกการอ่าน/เขียนไฟล์ของ Agent ต้องถูกกักไว้ภายในโฟลเดอร์โปรเจกต์ของตนใต้ `WORKSPACE_ROOT` เท่านั้น — ค่าเริ่มต้นบน Windows คือ `D:\poh-company\<company-slug>\<project-slug>` (`WORKSPACE_LAYOUT=nested`, เช่น `D:\poh-company\software-house\todo-app`) และบน Linux/macOS/Docker คือ `<WORKSPACE_ROOT>/<company-slug>/<project-slug>` (รองรับ `WORKSPACE_LAYOUT=flat` สำหรับ `<WORKSPACE_ROOT>/<project-slug>`) โดยต้องผ่านการตรวจ Path Normalization ป้องกัน Path Traversal (`..`), ชื่อสงวนของ Windows (`CON`, `NUL` ฯลฯ) และชื่อโฟลเดอร์ระบบ Monorepo เสมอ
4. **Terminal Whitelist:** อนุญาตเฉพาะคำสั่งใน `ALLOWED_TERMINAL_COMMANDS` และปฏิเสธทันทีหากพบ `BLOCKED_SHELL_PATTERNS` (`&&`, `||`, `;`, `|`, `rm -rf`, `sudo`, `curl`, `wget` ฯลฯ) โดยห้ามรันผ่าน `shell: true`
5. **Auto-Port & Auto-Kill:** กำหนดพอร์ตทดสอบเฉพาะช่วง `4100–4199` (`WORKER_PORT_RANGE`) และต้องปิด Child Process (Auto-Kill) ทุกครั้งหลังจบการทดสอบ, เมื่อ Pause หรือเมื่อเกิด Error
6. **Anti-Loop Guardrails:** จำกัดรอบวนแก้ QA/Visual ที่ `3–5` รอบ (`LOOP_GUARDRAILS`: default `3`, ceiling `5`) หากเกินเพดานให้ Auto-Pause (`status = 'paused'`) และแจ้ง alert หา Owner ทันที
7. **Git Branch Isolation, Auto-Commit & Hybrid GitHub Release:** ทุกโปรเจกต์ต้องมี `.git` แยกอิสระในโฟลเดอร์งานพร้อม Initial Anchor Commit (`.gitignore`) บน `baseBranch` (`main`) ก่อนแตก Feature/Fix Branch (`branch_name`) และ Auto-Commit รายสเต็ป ห้าม push โค้ดงานตรงเข้า `main` โดยรองรับ Hybrid Mode ผ่าน `GITHUB_REPO_MODE`: `auto_create` (สร้าง Private Repo ใหม่อัตโนมัติด้วย `auto_init: false` และ Prefix `GITHUB_REPO_PREFIX`) และ `single_repo` (แชร์ `GITHUB_TARGET_REPO`) รวมถึง Local-only fallback เมื่อไม่มี `GITHUB_TOKEN`
8. **Crash Recovery:** ทุกครั้งที่ Worker เริ่มทำงาน ต้องตรวจหาโปรเจกต์ของ `worker_id` ตนเองที่ค้างอยู่ในสถานะ `running` แล้วเปลี่ยนเป็น `paused` พร้อมบันทึกข้อความแจ้งสาเหตุ

---

## หมวด 6: Free-Tier Quota & Hybrid Context Policy

1. **Hybrid Context:** เก็บเอกสารสเปก (`.md`), โค้ด และบันทึกรายละเอียด (`.log`) ไว้ใน Local Workspace แล้วส่งเฉพาะสรุปสั้น (`summary_text`) ขึ้น `project_messages` บน Supabase เพื่อประหยัดพื้นที่ฐานข้อมูลและลดขนาด Prompt Token
2. **Realtime Broadcast for Animations:** สถานะแอนิเมชันตัวละคร (`agent:idle`, `agent:working`, `agent:alert`, `agent:handoff`, `task:done`) ให้ส่งผ่าน Supabase Realtime Broadcast เท่านั้น ห้ามเขียนลงตารางฐานข้อมูล
3. **Screenshot & Storage Policy:** แคปภาพเป็นรูปแบบ `webp` เฉพาะ Viewport `1440` และ `390`, คุมเพดาน `4–6` ภาพ/โปรเจกต์ (`SCREENSHOT_POLICY`), ตั้งวันหมดอายุลบอัตโนมัติใน `7` วัน (`expires_at`) และหากโควตา Vision เต็มให้ Fallback ไปตรวจสอบ DOM/Console (`dom_check_queue`)
4. **Rate Limiter & Ollama Local-Only Fallback (Zero-Cost Guardrail):**
   - ทุก LLM Call ต้องผ่าน Rate Limiter หากติด HTTP 429 หรือโควตาฟรีเต็ม ให้สลับไปยัง `fallback_model` (โมเดล Local บน Ollama) โดยอัตโนมัติ
   - **Zero-Cost Ollama Enforcement:** `OLLAMA_BASE_URL` ต้องชี้ไปยังเครื่อง Local หรือ Private LAN เท่านั้น (บล็อก `ollama.com` / Public URL) และต้องกรองโมเดลแบบ Cloud (`:cloud`, `-cloud` หรือมี `remote_host`/`remote_model`) ออกเสมอ เพื่อป้องกันค่าใช้จ่ายโดยไม่ตั้งใจ

---

## หมวด 7: UI/UX, Build Gate & Database Migration Policy

1. **UI/UX Direction:** ใช้ Split-Screen Dark Mode สไตล์มินิมอล (ฝั่งซ้ายแสดง Pixel Office Simulation / Workflow Canvas, ฝั่งขวาแสดง Project Chat Feed & Inspector), ซ่อน Scrollbar, ตัดปุ่มและกรอบตกแต่งที่ไม่จำเป็นออก
2. **Build Gate & Automated CI:** ก่อนจบทุก Task ต้องรันและผ่าน 0 errors ทั้ง:
   - `pnpm --filter @poh-company/shared build`
   - `pnpm -r typecheck`
   - `pnpm -r build`
   - และ GitHub Actions ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) จะรัน Build Gate อัตโนมัติทุกครั้งที่มี `push` หรือ `pull_request` เข้า `main` และ `dev` (ใช้ Node.js 22 + `pnpm` cache + `--frozen-lockfile`)
3. **Database Migration Policy:** ทุกคำสั่ง SQL ที่เปลี่ยนแปลงโครงสร้างฐานข้อมูล (Tables, Constraints, Indexes, Triggers, Functions, RLS Policies, Storage Buckets) และข้อมูลตั้งต้น **ต้องถูกบันทึกเก็บเป็นไฟล์ไว้ใน `supabase/migrations/` และ `supabase/seed.sql` เสมอ** ห้ามแก้ไขโครงสร้างลอยๆ บน Supabase Cloud โดยไม่เก็บไฟล์ไว้ใน Repository
