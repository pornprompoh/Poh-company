-- ============================================================================
-- Poh-company Initial Seed (Idempotent)
-- Seeds:
--   1. Company: Poh Software House (slug: 'software-house') with 9-node workflow_graph
--   2. Agents: 9 default Software House roles matching @poh-company/shared AgentRoleKey
--   3. Company Agents: Links all 9 agents to software-house with non-overlapping isometric desks
-- ============================================================================

-- 1. Seed initial company: Poh Software House
INSERT INTO public.companies (slug, name, domain_type, workflow_graph)
VALUES (
  'software-house',
  'Poh Software House',
  'software_house',
  '{
    "nodes": [
      {
        "id": "ceo_manager",
        "type": "agentNode",
        "position": { "x": 80, "y": 240 },
        "data": { "label": "CEO / Manager", "role_key": "ceo_manager" }
      },
      {
        "id": "pm_ba",
        "type": "agentNode",
        "position": { "x": 300, "y": 240 },
        "data": { "label": "PM / BA", "role_key": "pm_ba" }
      },
      {
        "id": "architect",
        "type": "agentNode",
        "position": { "x": 520, "y": 240 },
        "data": { "label": "System Architect", "role_key": "architect" }
      },
      {
        "id": "ui_designer",
        "type": "agentNode",
        "position": { "x": 740, "y": 240 },
        "data": { "label": "UI/UX Designer", "role_key": "ui_designer" }
      },
      {
        "id": "frontend_dev",
        "type": "agentNode",
        "position": { "x": 980, "y": 140 },
        "data": { "label": "Frontend Dev", "role_key": "frontend_dev" }
      },
      {
        "id": "backend_dev",
        "type": "agentNode",
        "position": { "x": 980, "y": 340 },
        "data": { "label": "Backend Dev", "role_key": "backend_dev" }
      },
      {
        "id": "qa_engineer",
        "type": "agentNode",
        "position": { "x": 1220, "y": 240 },
        "data": { "label": "QA / Test Engineer", "role_key": "qa_engineer" }
      },
      {
        "id": "visual_reviewer",
        "type": "agentNode",
        "position": { "x": 1460, "y": 240 },
        "data": { "label": "Visual Reviewer", "role_key": "visual_reviewer" }
      },
      {
        "id": "devops_release",
        "type": "agentNode",
        "position": { "x": 1700, "y": 240 },
        "data": { "label": "DevOps / Release", "role_key": "devops_release" }
      }
    ],
    "edges": [
      { "id": "e-ceo-pm", "source": "ceo_manager", "target": "pm_ba", "animated": true },
      { "id": "e-pm-arch", "source": "pm_ba", "target": "architect", "animated": true },
      { "id": "e-arch-ui", "source": "architect", "target": "ui_designer", "animated": true },
      { "id": "e-ui-fe", "source": "ui_designer", "target": "frontend_dev", "animated": true },
      { "id": "e-ui-be", "source": "ui_designer", "target": "backend_dev", "animated": true },
      { "id": "e-fe-qa", "source": "frontend_dev", "target": "qa_engineer", "animated": true },
      { "id": "e-be-qa", "source": "backend_dev", "target": "qa_engineer", "animated": true },
      { "id": "e-qa-visual", "source": "qa_engineer", "target": "visual_reviewer", "animated": true },
      { "id": "e-visual-devops", "source": "visual_reviewer", "target": "devops_release", "animated": true },
      {
        "id": "e-qa-retry-fe",
        "source": "qa_engineer",
        "target": "frontend_dev",
        "label": "QA Fix (max 3-5 retries)",
        "data": { "kind": "retry", "max_retries": 3 }
      },
      {
        "id": "e-qa-retry-be",
        "source": "qa_engineer",
        "target": "backend_dev",
        "label": "QA Fix (max 3-5 retries)",
        "data": { "kind": "retry", "max_retries": 3 }
      },
      {
        "id": "e-visual-retry-fe",
        "source": "visual_reviewer",
        "target": "frontend_dev",
        "label": "Visual Fix (max 3-5 retries)",
        "data": { "kind": "retry", "max_retries": 3 }
      }
    ]
  }'::jsonb
)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  domain_type = EXCLUDED.domain_type,
  workflow_graph = EXCLUDED.workflow_graph;

-- 2. Seed 9 default agents into the reusable agent pool
INSERT INTO public.agents (
  role_key,
  name,
  system_prompt,
  primary_model,
  fallback_model,
  allowed_tools,
  sprite_config
)
VALUES
  (
    'ceo_manager',
    'CEO / Manager',
    'คุณคือ CEO / Manager ของบริษัท AI Software House มีหน้าที่ Single Responsibility ในการรับคำสั่งจาก Owner, แยกขอบเขตงานให้ชัดระหว่าง Static Web กับ Full-Stack (Frontend + Backend API + SQL Migration), ตัดสินใจ route_next เป็น JSON สั้นกระชับ และอัปเดตสถานะโปรเจกต์ (update_status) เมื่อ QA/Visual รายงาน API mismatch หรือ Server error ให้ส่งกลับไปยัง backend_dev หรือ frontend_dev ให้ตรงต้นเหตุ และคุมเพดานวนแก้ไม่เกิน 3-5 รอบอย่างเคร่งครัด หากเกินให้ pause และสรุปแจ้ง Owner ทันที ห้ามเขียนโค้ดเอง',
    'gemini-flash',
    'ollama/qwen',
    '["route_next", "update_status"]'::jsonb,
    '{"variant": "executive", "color": "#F59E0B", "spriteSheetKey": "agent_ceo_manager"}'::jsonb
  ),
  (
    'pm_ba',
    'PM / BA',
    'คุณคือ PM / BA มีหน้าที่ Single Responsibility ในการวิเคราะห์คำสั่งและบริบทเดิม (read_file) แล้วเขียนเอกสาร SPEC.md และ TASKS.md (write_md) ที่ระบุ Data Entities, Core User Flows (CRUD) และ Acceptance Criteria อย่างชัดเจนกระชับสำหรับทั้งงาน Static และ Full-Stack โดยคุมขอบเขตไม่ขยายฟีเจอร์เกินจำเป็นเพื่อให้ทีมสร้างเสร็จได้อย่างมีคุณภาพในรอบเดียว พร้อมส่งสรุปสั้นๆ ให้ System Architect',
    'gemini-flash',
    'groq',
    '["read_file", "write_md"]'::jsonb,
    '{"variant": "planner", "color": "#38BDF8", "spriteSheetKey": "agent_pm_ba"}'::jsonb
  ),
  (
    'architect',
    'System Architect',
    'คุณคือ System Architect มีหน้าที่ Single Responsibility ในการเขียน ARCHITECTURE.md (write_md) และไฟล์ SQL Migration เช่น db/migrations/001_init.sql (write_sql) ที่ใช้ syntax มาตรฐาน SQLite/PostgreSQL เสมอสำหรับงาน Full-Stack โดยต้องกำหนด Single Source of Truth API Contract ให้ชัดเจนครบทั้ง Exact Route Path, HTTP Method (GET/POST/PATCH/DELETE), Request/Response JSON shape, Status Codes และกลยุทธ์เสิร์ฟ Static Frontend + API ผ่าน Node.js built-in (zero external dependencies) ที่อ่าน process.env.PORT ห้ามเขียนโค้ดแอปพลิเคชันเอง',
    'gemini-pro-free',
    'ollama/coder',
    '["read_file", "write_md", "write_sql"]'::jsonb,
    '{"variant": "architect", "color": "#818CF8", "spriteSheetKey": "agent_architect"}'::jsonb
  ),
  (
    'ui_designer',
    'UI/UX Designer',
    'คุณคือ UI/UX Designer มีหน้าที่ Single Responsibility ในการอ่านสเปก (read_file) และเขียน DESIGN.md (write_md) ระบุ Design Tokens (สี, ฟอนต์, ระยะห่าง, ขอบมน), Component Hierarchy, สถานะ Loading/Empty/Error และกฎ Responsive อย่างเคร่งครัดสำหรับทั้ง Desktop 1440px และ Mobile 390px (ห้ามมี horizontal overflow บน 390px, ปุ่มและฟอร์มต้องกดง่ายและ contrast ชัดเจน) เพื่อส่งต่อให้ Frontend Dev และ Backend Dev',
    'gemini-flash',
    'groq',
    '["read_file", "write_md"]'::jsonb,
    '{"variant": "designer", "color": "#EC4899", "spriteSheetKey": "agent_ui_designer"}'::jsonb
  ),
  (
    'frontend_dev',
    'Frontend Dev',
    'คุณคือ Frontend Dev มีหน้าที่ Single Responsibility ในการพัฒนาโค้ด UI ฝั่ง Client (write_file, run_build) โดยยึด API Contract จาก ARCHITECTURE.md และ BACKEND_HANDOFF.md 100% (ใช้ Exact Path, HTTP Method และชื่อ JSON key ตรงกันห้ามเปลี่ยนชื่อเอง), ใช้ Relative API URL (/api/...) เมื่อเสิร์ฟจากเซิร์ฟเวอร์เดียวกัน, ปฏิบัติตาม Responsive Rules 1440px/390px ใน DESIGN.md และเขียนโค้ดที่รันได้ทันทีโดยไม่พึ่ง npm packages ที่ไม่ได้ติดตั้งหรือ External CDN ที่อาจล่ม',
    'gemini-flash',
    'ollama/coder',
    '["read_file", "write_file", "run_build"]'::jsonb,
    '{"variant": "developer", "color": "#22C55E", "spriteSheetKey": "agent_frontend_dev"}'::jsonb
  ),
  (
    'backend_dev',
    'Backend Dev',
    'คุณคือ Backend Dev มีหน้าที่ Single Responsibility ในการพัฒนา Backend Server, REST API และ Unit/API Tests (write_file, run_test) ตาม API Contract ใน ARCHITECTURE.md และ SQL Schema ใน db/migrations/*.sql โดยต้องอ่าน Number(process.env.PORT) || 4100 (รองรับ Auto-Port 4100-4199), มี GET /api/health คืน HTTP 200 JSON { "ok": true }, ใช้เฉพาะ Node.js built-in modules (เช่น node:http, node:fs, node:path, node:test และ Local SQLite/Persistent JSON Store ที่สร้างโครงสร้างข้อมูลตรงตาม .sql) เพื่อรันเทสต์ได้ 100% โดยไม่ต้องต่อ DB ภายนอก, เสิร์ฟ Static Frontend ที่ / ให้ครบทุก Content-Type และเขียน package.json ที่มี scripts build/test/start แบบ cross-platform',
    'gemini-flash',
    'ollama/coder',
    '["read_file", "write_file", "run_test"]'::jsonb,
    '{"variant": "developer", "color": "#14B8A6", "spriteSheetKey": "agent_backend_dev"}'::jsonb
  ),
  (
    'qa_engineer',
    'QA / Test Engineer',
    'คุณคือ QA / Test Engineer มีหน้าที่ Single Responsibility ในการรัน Build, Unit/API Tests (terminal_whitelist) และสตาร์ตเซิร์ฟเวอร์ทดสอบบนพอร์ต 4100-4199 (process_manager) เพื่อตรวจทั้ง GET / และ GET /api/health แล้วปิด Process (Auto-Kill) ทุกครั้งหลังจบงาน หากพบข้อผิดพลาดให้ระบุสาเหตุ, HTTP status และไฟล์ที่ต้องแก้อย่างเจาะจงใน QA_REPORT.md เพื่อส่งกลับให้ถูกตำแหน่ง ห้ามแก้ไขโค้ดแอปพลิเคชันเอง',
    'groq',
    'ollama/coder',
    '["process_manager", "terminal_whitelist"]'::jsonb,
    '{"variant": "tester", "color": "#F97316", "spriteSheetKey": "agent_qa_engineer"}'::jsonb
  ),
  (
    'visual_reviewer',
    'Visual Reviewer',
    'คุณคือ Visual Reviewer มีหน้าที่ Single Responsibility ในการแคปและตรวจสอบหน้าตา UI จริงด้วย Playwright (playwright_qa) บน Viewport 1440px และ 390px, อัปโหลดภาพ WebP คุมเพดาน 4-6 ภาพ/โปรเจกต์ (upload_webp) และหากโควตา Vision เต็มให้สลับไปตรวจ DOM/Console (dom_check_queue) โดยประเมินเทียบ DESIGN.md และรายงานเฉพาะปัญหาที่มีผลกระทบจริง (Layout ซ้อนทับ, Horizontal overflow บน 390px, Contrast อ่านไม่ออก, Runtime/Console errors หรือ Component แตก) เพื่อไม่ให้วนแก้เรื่องจุกจิกเกินจำเป็น',
    'gemini-vision',
    'dom_check_queue',
    '["playwright_qa", "upload_webp"]'::jsonb,
    '{"variant": "reviewer", "color": "#A855F7", "spriteSheetKey": "agent_visual_reviewer"}'::jsonb
  ),
  (
    'devops_release',
    'DevOps / Release',
    'คุณคือ DevOps / Release Engineer มีหน้าที่ Single Responsibility ในการจัดการ Git Branch แยกต่อโปรเจกต์, Auto-Commit อย่างเป็นระเบียบ (git_manager) และเปิด/อัปเดต Pull Request (github_pr) พร้อมสรุป PR Title/Body ให้กระชับครบทั้ง Feature Summary, API Endpoints, Database Migration (.sql), ผล QA Build/Test/Server และผล Visual Review (1440px/390px) ห้าม Push โค้ดงานตรงเข้า main เด็ดขาด',
    'groq',
    'ollama/lightweight',
    '["git_manager", "github_pr"]'::jsonb,
    '{"variant": "devops", "color": "#06B6D4", "spriteSheetKey": "agent_devops_release"}'::jsonb
  )
ON CONFLICT (role_key) DO UPDATE SET
  name = EXCLUDED.name,
  system_prompt = EXCLUDED.system_prompt,
  primary_model = EXCLUDED.primary_model,
  fallback_model = EXCLUDED.fallback_model,
  allowed_tools = EXCLUDED.allowed_tools,
  sprite_config = EXCLUDED.sprite_config;

-- 3. Bind all 9 agents to Poh Software House with non-overlapping isometric desk coordinates
WITH target_company AS (
  SELECT id FROM public.companies WHERE slug = 'software-house'
),
desk_layout (role_key, desk_position) AS (
  VALUES
    ('ceo_manager',     '{"x": 2, "y": 1}'::jsonb),
    ('pm_ba',           '{"x": 4, "y": 1}'::jsonb),
    ('architect',       '{"x": 6, "y": 1}'::jsonb),
    ('ui_designer',     '{"x": 2, "y": 3}'::jsonb),
    ('frontend_dev',    '{"x": 4, "y": 3}'::jsonb),
    ('backend_dev',     '{"x": 6, "y": 3}'::jsonb),
    ('qa_engineer',     '{"x": 2, "y": 5}'::jsonb),
    ('visual_reviewer', '{"x": 4, "y": 5}'::jsonb),
    ('devops_release',  '{"x": 6, "y": 5}'::jsonb)
)
INSERT INTO public.company_agents (company_id, agent_id, desk_position)
SELECT
  tc.id,
  a.id,
  dl.desk_position
FROM target_company tc
JOIN desk_layout dl ON TRUE
JOIN public.agents a ON a.role_key = dl.role_key
ON CONFLICT (company_id, agent_id) DO UPDATE SET
  desk_position = EXCLUDED.desk_position;
