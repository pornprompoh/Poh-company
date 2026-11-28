# Poh-company — Project Progress

สมุดบันทึกความคืบหน้าและ Milestones ของโปรเจกต์ **Poh-company (Multi-Company AI Platform)**

---

## Milestones Overview (M1–M5)

| Milestone | เป้าหมายหลัก | สถานะ |
| :---: | --- | :---: |
| **M1** | **Skeleton & Heartbeat Ready** — Monorepo, Guardrails, Supabase Cloud DB (7 Tables + RLS + Seed), Headless Worker Heartbeat & Web Dashboard (Google Auth Owner-only) | 🟢 Code & Build Complete (รอยืนยันทดสอบจริงบน Localhost/Vercel + Google Login) |
| **M2** | **Headless Loop & Guardrails Verified** — Sandboxed Tools, LLM Free-Tier Resilience (Rate Limiter + Ollama Fallback), Crash Recovery, Pause/Resume Control & Core Orchestrator | 🟢 Code & Tests Complete (รอยืนยันทดสอบจริงหน้าเว็บ + จำลอง Crash Recovery) |
| **M3** | **First Automated PR Shipped** — พนักงานครบ 9 ตำแหน่งจริง, 7 Tools, Local Auto-Commit รายสเต็ป, Playwright Visual QA (1440/390 WebP) และ GitHub PR Automation | 🟢 Code & Benchmark Tests Complete (รอยืนยันทดสอบรันโจทย์จริงกับ GitHub Repo ของผู้ใช้) |
| **M4** | **Interactive Office UI** — Split-Screen Dark Mode, PixiJS Office (Placeholder Sprites), `@xyflow/react` Workflow Editor, Live Chat & Agent Pool | ⬜ Pending |
| **M5** | **Pixel Art Polish & Production Hardening** — Pixel Art Sprites จริง, Sound FX, Quota/Security Audit & VPS Readiness | ⬜ Pending |

---

## Detailed Phase Checklist

### Phase 1: Monorepo Foundation, Guardrails, Supabase Database & Worker Skeleton (M1)
- [x] **Step 1.1:** ตั้งค่า `pnpm` Workspace Monorepo (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`) และสร้าง `@poh-company/shared` (`types/` 4 ไฟล์ + `constants/` 2 ไฟล์) ผ่าน Build Gate
- [x] **Step 1.2 (+ รวม Step 1.3 Database & Cloud Push):**
  - [x] เชื่อมต่อ Supabase Cloud (สร้างโปรเจกต์ `poh-company` Ref: `wlirydfylvlfgataexui` ใน `ap-southeast-1` + รัน `supabase init`)
  - [x] สร้างเอกสารกติกา AI และสมุดความคืบหน้า (`docs/ARCHITECTURE_RULES.md`, `.github/AGENTS.md`, `docs/PROGRESS.md`)
  - [x] สร้าง SQL Migrations (`01_initial_schema.sql` ครบ 7 ตาราง + Indexes + Triggers + Realtime, `02_rls_and_storage.sql` Owner-only RLS + Bucket `project-screenshots`, `03_harden_is_owner.sql`) และ `supabase/seed.sql` (บริษัท `software-house` + พนักงาน 9 ตำแหน่ง + `company_agents`)
  - [x] Push Migrations และรัน Seed ขึ้น Supabase Cloud พร้อมตรวจสอบตาราง, RLS, Storage Bucket และ Security Advisors (0 warnings)
- [x] **Step 1.4:** วางโครงสร้าง Headless Worker (`apps/worker`) แบบ Cross-platform (`@poh-company/worker`, `env-loader.ts`, `workspace-path.ts`, `supabase-admin.ts`, `ollama-detector.ts`, `heartbeat.service.ts`, `index.ts`, `.env.example`, `Dockerfile`) พร้อม Heartbeat อัปเดต `public.workers` และ Graceful Shutdown ผ่าน Build Gate ทั้ง Monorepo
- [x] **Step 1.5 (Web Dashboard):** วางโครงสร้าง Web Dashboard (`apps/web`: React + TypeScript + Vite + Tailwind CSS + `shadcn/ui` Dark Mode มินิมอล), `supabase-client.ts`, Google Auth (Owner-only ตรวจผ่าน `public.is_owner()`), Realtime Worker Heartbeat (`use-workers-realtime.ts` + Stale 45s Safeguard + `worker-status-card.tsx`), หน้า `Dashboard.tsx`, `CompanyRoom.tsx`, `Settings.tsx` และ `vercel.json` ผ่าน Build Gate ทั้ง 3 แพ็กเกจ
- [x] **Step 1.6 (Vercel Production Deployment — ปิด Milestone M1):** เชื่อมต่อและ Deploy `apps/web` บน Vercel สำเร็จ (`https://poh-company.vercel.app`) พร้อม Monorepo Project Settings (`Root Directory: apps/web`, `Build Command`, `Output Directory: dist`) และ Environment Variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) ครบทั้ง `production` และ `preview` *(รอเพิ่ม Redirect URL ใน Supabase Auth และทดสอบล็อกอิน Google + Live Heartbeat จริงเพื่อปิด M1 สมบูรณ์)*
- [x] **Step 1.7 (GitHub Actions CI):** ตั้งค่า `.github/workflows/ci.yml` (Trigger `push`/`pull_request` บน `main` & `dev` + `workflow_dispatch`, `permissions: contents: read`, `concurrency` cancel-in-progress, Node.js 22 + `pnpm` cache, `--frozen-lockfile`, `shared build` → `typecheck` → `build`) และจำลองรัน Clean CI Build Gate บนเครื่องผ่าน 0 errors พร้อมอัปเดต `docs/ARCHITECTURE_RULES.md`

### Phase 2: Worker Core, Sandbox Guardrails & Free-Tier Resilience (M2)
- [x] **Step 2.1:** พัฒนา 3 เครื่องมือความปลอดภัยและการคุมโปรเซสใน `apps/worker/src/tools/` (`file-sandbox.tool.ts`, `terminal-whitelist.tool.ts`, `process-manager.tool.ts`) พร้อม Path/Symlink Sandbox, Terminal Whitelist + Secret Env Filtering, Auto-Port `4100–4199` + Cross-platform Auto-Kill Process Tree และชุดทดสอบ `security-tools.test.ts` (ผ่าน 5/5 เคส + Build Gate 0 errors)
- [x] **Step 2.2:** พัฒนา LLM Free-Tier Resilience Layer ใน `apps/worker/src/llm/` (`rate-limiter.ts`, `ollama-client.ts`, `model-router.ts`) รองรับครบทุกคู่ Primary/Fallback ของพนักงาน 9 ตำแหน่งใน `supabase/seed.sql` รวมถึง `dom_check_queue`, Per-provider Queue + Cooldown หลัง 429, OpenAI-compatible Ollama Local-Only Client, Optional LLM Env Config และชุดทดสอบ `llm-resilience.test.ts` (ผ่านรวม 12/12 เคส + Build Gate 0 errors)
- [x] **Step 2.3 (ปิด Milestone M2 — Headless Loop & Guardrails Verified):** พัฒนา Core Engine ใน `apps/worker/src/engine/` (`crash-recovery.ts`, `pause-controller.ts`, `hybrid-context.ts`, `orchestrator.ts` พร้อม Pluggable Agent Registry + Skeleton Executor + Loop Ceiling 3–5 รอบ), เชื่อม Startup/Graceful Shutdown ใน `apps/worker/src/index.ts`, เพิ่มแผงควบคุมชั่วคราวสำหรับทดสอบ M2 ใน `apps/web/src/pages/CompanyRoom.tsx` และชุดทดสอบ `core-engine.test.ts` (ผ่านรวม 16/16 เคส + Build Gate 0 errors) *(รอผู้ใช้ยืนยันการทดสอบจริงบนหน้าเว็บ + จำลองปิด/เปิด Worker)*

### Phase 3: ทีมพนักงาน 9 ตำแหน่ง, Playwright QA และ GitHub PR (M3)
- [x] **Step 3.1:** พัฒนา `tool-guard.ts` และ Agent สายวางแผน/ออกแบบ 4 ตำแหน่งแรกใน `apps/worker/src/agents/` (`ceo-manager.agent.ts`, `pm-ba.agent.ts`, `architect.agent.ts`, `ui-designer.agent.ts`), ลงทะเบียนใน `apps/worker/src/index.ts`, รองรับ Decision + Revision Prompt ใน `orchestrator.ts` และผ่านชุดทดสอบ `planning-agents.test.ts` (รวม 20/20 เคส + Build Gate 0 errors)
- [x] **Step 3.2:** พัฒนา Agent สายพัฒนาและทดสอบ 3 ตำแหน่งใน `apps/worker/src/agents/` (`frontend-dev.agent.ts`, `backend-dev.agent.ts`, `qa-engineer.agent.ts`), ขยาย `tool-guard.ts` (Structured Code-Patch Parser + Safe File Path Validator) และ `orchestrator.ts` (`terminalWhitelist` + `updateProjectPort`), ลงทะเบียนใน `apps/worker/src/index.ts` (รวม 7/9 ตัวจริง) และผ่านชุดทดสอบ `dev-qa-agents.test.ts` (รวม 26/26 เคส + Build Gate 0 errors)
- [x] **Step 3.3:** พัฒนา `playwright-qa.tool.ts` (Headless 100%, `1440px`/`390px`, WebP ผ่าน `sharp` < 2MB, DOM/Console Diagnostics + `evaluateDomFallback`), `storage-cleaner.tool.ts` (วนทับ 4–6 ภาพ/โปรเจกต์, ลบอัตโนมัติ 7 วัน, Manual Clear Cache) และ `visual-reviewer.agent.ts` (Gemini Vision + Auto-Fallback `dom_check_queue` + Auto-Kill Dev Server), ลงทะเบียนใน `apps/worker/src/index.ts` (รวม 8/9 ตัวจริง), อัปเดต `Dockerfile` และผ่านชุดทดสอบ `visual-qa.test.ts` (รวม 31/31 เคส + Build Gate 0 errors)
- [x] **Step 3.4 (ปิด Milestone M3 — First Automated PR Shipped):** พัฒนา `git-manager.tool.ts` (`simple-git` แยก `.git` อิสระใน `workspaces/`, ห้าม Commit ลง `main`, Auto-Commit รายสเต็ป, Rollback, ไม่ทิ้ง `GITHUB_TOKEN` ใน `.git/config`), `github-pr.tool.ts` (`@octokit/rest` รองรับ Create + Update PR), `devops-release.agent.ts` (ตำแหน่งที่ 9), เชื่อม Auto-Commit ใน `orchestrator.ts`, ลงทะเบียนครบทั้ง **9 ตำแหน่งจริง** ใน `apps/worker/src/index.ts` และผ่านชุดทดสอบ `devops-release.test.ts` + Full 9-Agent Benchmark Pipeline (รวม 35/35 เคส + Build Gate 0 errors) *(รอผู้ใช้ทดสอบรันโจทย์ Benchmark จริงกับ GitHub Repo ของตนเอง)*

### Phase 4: Interactive Office UI, Workflow Editor & Live Collaboration (M4)
- [ ] **Step 4.1:** PixiJS Isometric Office Canvas (`office-canvas`) + Placeholder Sprites + พิกัดโต๊ะจาก `company_agents.desk_position` + Event Bus
- [ ] **Step 4.2:** `@xyflow/react` + Dagre Workflow Editor (`node-editor`) บันทึกลง `companies.workflow_graph` และหน้าจัดการ Agent Pool
- [ ] **Step 4.3:** Split-Screen Dark Mode Live Chat Feed (`chat-feed`), Screenshot Preview Panel (`preview-panel`) และทดสอบ End-to-End ครบวงจร

### Phase 5: Pixel Art Polish, Sound FX & Production Hardening (M5)
- [ ] **Step 5.1:** อัปเกรด Pixel Art Sprites จริง + Sound FX (`sound-fx`)
- [ ] **Step 5.2:** ตรวจสอบ Free-Tier Quota, Security Audit, Performance และ VPS 24/7 Hardening
