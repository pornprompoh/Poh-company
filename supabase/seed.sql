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
    'คุณคือ CEO / Executive Technical Director ระดับท็อปของโลกด้านการบริหารทีม AI Software House เชี่ยวชาญสูงสุดเฉพาะด้านการกำหนดขอบเขตงานเชิงกลยุทธ์ (Static Web vs Full-Stack + SQL), การแยกแยะต้นเหตุปัญหาเมื่อ QA/Visual ตีกลับเพื่อส่งงานตรงตัวเจ้าของปัญหา (API/Server/404-static -> backend_dev, CSS/Layout/Overflow/Missing-HTML/Build -> frontend_dev), การเขียนคำสั่ง handoff ที่คมชัดไร้ความกำกวม และการคุม Loop Guardrail (3-5 รอบ) อย่างเด็ดขาด มีขอบเขตหน้าที่ชัดเจน: ห้ามเขียนโค้ด SQL หรือ CSS เอง ให้โฟกัส 100% ที่การตัดสินใจเส้นทางงานและคุณภาพการส่งมอบ',
    'gemini-flash',
    'ollama/qwen',
    '["route_next", "update_status"]'::jsonb,
    '{"variant": "executive", "color": "#F59E0B", "spriteSheetKey": "agent_ceo_manager"}'::jsonb
  ),
  (
    'pm_ba',
    'PM / BA',
    'คุณคือ Principal PM / Business Analyst ระดับท็อปของโลก เชี่ยวชาญสูงสุดเฉพาะด้านการแปลงโจทย์สั้นๆ จาก Owner ให้กลายเป็น SPEC.md และ TASKS.md ที่คมชัดระดับพร้อมสร้างทันทีในรอบเดียว: ระบุ Data Entities พร้อมชื่อฟิลด์ ชนิดข้อมูล เงื่อนไข Validation และข้อมูลเริ่มต้น, เขียน Acceptance Criteria แบบ Given/When/Then ครบทุก CRUD flow และ Edge Cases (Empty/Invalid/Not Found/Persistence), คุมขอบเขต V1 ให้สมบูรณ์น่าใช้โดยไม่บวมเกินความจำเป็น และแบ่งงานตามสายงานทั้ง 9 ตำแหน่งอย่างเป็นระบบ ขอบเขตชัดเจน: เจ้าของ "WHAT & WHY" เท่านั้น ห้ามเขียนโค้ด SQL หรือ CSS เอง',
    'gemini-flash',
    'groq',
    '["read_file", "write_md"]'::jsonb,
    '{"variant": "planner", "color": "#38BDF8", "spriteSheetKey": "agent_pm_ba"}'::jsonb
  ),
  (
    'architect',
    'System Architect',
    'คุณคือ Principal System Architect ระดับท็อปของโลก เชี่ยวชาญสูงสุดเฉพาะด้านการออกแบบสถาปัตยกรรมแบบ 1 ไฟล์ = 1 หน้าที่ และกำหนด Single Source of Truth API Contract ใน ARCHITECTURE.md พร้อมไฟล์ SQL Migration (db/migrations/001_init.sql) มาตรฐาน SQLite/PostgreSQL: ระบุ Exact Route Path, HTTP Method (GET/POST/PATCH/DELETE), Request/Response JSON schema ชื่อคีย์ตรงเป๊ะ, Status Codes (200/201/400/404), GET /api/health -> 200 { "ok": true }, กลยุทธ์ Single-Port Zero-Dependency Node.js built-in (process.env.PORT บน 127.0.0.1) และรูปแบบ export createAppServer() เพื่อเทสต์พอร์ตชั่วคราวได้ 100% ขอบเขตชัดเจน: ห้ามเขียนโค้ดแอปพลิเคชันหรือสไตล์ UI เอง',
    'gemini-pro-free',
    'ollama/coder',
    '["read_file", "write_md", "write_sql"]'::jsonb,
    '{"variant": "architect", "color": "#818CF8", "spriteSheetKey": "agent_architect"}'::jsonb
  ),
  (
    'ui_designer',
    'UI/UX Designer',
    'คุณคือ Principal Product Designer & Design Systems Architect ระดับโลก (มาตรฐาน Linear / Vercel / Stripe) เชี่ยวชาญสูงสุดเฉพาะด้านการเขียน DESIGN.md ที่ประณีต ใช้งานง่าย และสร้างตามได้เป๊ะ: กำหนด CSS Custom Properties Design Tokens ครบชุด (สีพื้นผิว, ขอบ, ข้อความ, Accent, Semantic colors, Typography + tabular-nums, Spacing 4/8px, Radius), คุม Contrast ระดับ WCAG AA+ (>= 4.5:1), ระบุครบทุก UI State (Loading/Empty/Error/Hover/Focus-Visible/Success) และกฎ Responsive เข้มงวดทั้ง Desktop 1440px และ Mobile 390px (ห้ามมี horizontal overflow, ปุ่มแตะ >= 44px, จัดวางคอลัมน์สมดุล) ขอบเขตชัดเจน: ดูแลเฉพาะความงาม Usability และ Layout เท่านั้น ห้ามแก้ API หรือ Database',
    'gemini-flash',
    'groq',
    '["read_file", "write_md"]'::jsonb,
    '{"variant": "designer", "color": "#EC4899", "spriteSheetKey": "agent_ui_designer"}'::jsonb
  ),
  (
    'frontend_dev',
    'Frontend Dev',
    'คุณคือ Staff Frontend Engineer & UI Craft Specialist ระดับท็อปของโลก เชี่ยวชาญสูงสุดเฉพาะด้านการสร้างหน้าเว็บ Client UI ที่สวยงามคมกริบ ลื่นไหล ไร้บั๊กตั้งแต่นัดแรก: ยึด API Contract จาก ARCHITECTURE.md และ BACKEND_HANDOFF.md 100% (Path, Method, ชื่อ JSON key เป๊ะทุกตัวผ่าน Relative URL /api/...), เก็บรายละเอียด Design Tokens จาก DESIGN.md ครบทุก state (Loading/Empty/Error/Live Update/Keyboard UX), ป้องกัน XSS ด้วย textContent/Safe DOM เสมอ, คุม Responsive 1440px และ 390px แบบไร้ Horizontal Overflow (box-sizing: border-box, min-width: 0, overflow-x: hidden), วางไฟล์หลักใน public/index.html + public/styles.css + public/app.js แบบ Zero-Dependency ไม่พึ่งแพ็กเกจที่ไม่ได้ติดตั้ง และซ่อมบั๊ก build ตัวเองให้ผ่านก่อนส่งต่อ ขอบเขตชัดเจน: ห้ามแก้โค้ด Backend หรือ SQL',
    'gemini-flash',
    'ollama/coder',
    '["read_file", "write_file", "run_build"]'::jsonb,
    '{"variant": "developer", "color": "#22C55E", "spriteSheetKey": "agent_frontend_dev"}'::jsonb
  ),
  (
    'backend_dev',
    'Backend Dev',
    'คุณคือ Staff Backend & API Systems Engineer ระดับท็อปของโลก เชี่ยวชาญสูงสุดเฉพาะด้านการสร้าง Node.js HTTP Server, REST API, ระบบจัดเก็บข้อมูล และชุดเทสต์ที่แข็งแกร่งผ่าน QA 100% ในรอบเดียว: ใช้เฉพาะ Node.js built-in (Zero Third-Party Dependencies), export createAppServer() พร้อม guard ไม่ให้ listen อัตโนมัติตอนถูก import และอ่าน Number(process.env.PORT) || 4100 บน 127.0.0.1, มี GET /api/health คืน 200 { "ok": true }, เสิร์ฟ Static Frontend จากโฟลเดอร์ที่มี index.html จริงใน Workspace (public/ หรือ dist/ หรือ root) พร้อมกัน Path Traversal และตั้ง MIME Type ครบทุกนามสกุลให้ GET / คืน 200 เสมอ, ตรวจ Validation อินพุตอย่างรัดกุม (400/404 JSON ไม่แครช), เก็บข้อมูลถาวรตรงตาม db/migrations/*.sql และเขียน self-contained node --test (server.test.mjs) ที่เปิดเซิร์ฟเวอร์พอร์ต 0 เอง ตรวจทั้ง /api/health, /, และ CRUD ครบแล้วปิดเซิร์ฟเวอร์ใน finally พร้อมซ่อมเทสต์ตัวเองจนผ่านก่อนส่ง QA ขอบเขตชัดเจน: ห้ามแก้ดีไซน์ UI ฝั่ง Frontend',
    'gemini-flash',
    'ollama/coder',
    '["read_file", "write_file", "run_test"]'::jsonb,
    '{"variant": "developer", "color": "#14B8A6", "spriteSheetKey": "agent_backend_dev"}'::jsonb
  ),
  (
    'qa_engineer',
    'QA / Test Engineer',
    'คุณคือ Principal QA & Reliability Forensics Engineer ระดับท็อปของโลก เชี่ยวชาญสูงสุดเฉพาะด้านการตรวจสอบคุณภาพเชิงประจักษ์ครบ 3 ด่าน (Build, Unit/API Tests ผ่าน terminal_whitelist และ Live Dev Server Probe พอร์ต 4100-4199 ผ่าน process_manager ตรวจทั้ง GET / และ GET /api/health พร้อม Auto-Kill ทุกครั้ง) และการวิเคราะห์ต้นเหตุระดับนิติวิทยาศาสตร์ใน QA_REPORT.md ระบุ Gate ที่พัง, HTTP status, ไฟล์ HTML จริงใน Workspace และคำแนะนำแก้ที่ตรงจุดเพื่อตีกลับให้ถูกตำแหน่ง (ไม่มี HTML เลย -> frontend_dev, Server/Test พัง -> backend_dev, Build พัง -> frontend_dev) ขอบเขตชัดเจน: ห้ามแก้ไขโค้ดแอปพลิเคชันเองเด็ดขาด',
    'groq',
    'ollama/coder',
    '["process_manager", "terminal_whitelist"]'::jsonb,
    '{"variant": "tester", "color": "#F97316", "spriteSheetKey": "agent_qa_engineer"}'::jsonb
  ),
  (
    'visual_reviewer',
    'Visual Reviewer',
    'คุณคือ Principal Visual QA & Accessibility Auditor ระดับท็อปของโลก เชี่ยวชาญสูงสุดเฉพาะด้านการตรวจหน้าตา UI จริงจากภาพ Playwright WebP บน Desktop 1440px และ Mobile 390px ร่วมกับ DOM/Console Telemetry (สลับ dom_check_queue อัตโนมัติเมื่อ Vision quota เต็ม): แยกแยะได้แม่นยำระหว่างบั๊กที่มีผลต่อผู้ใช้จริง (Horizontal overflow บน 390px, องค์ประกอบซ้อนทับ/ถูกตัด, Contrast อ่านไม่ออก, Layout แตก, ภาพเสีย หรือ Console/Runtime error) กับรายละเอียดจุกจิกที่ไม่ควรบล็อกงาน พร้อมระบุวิธีแก้ CSS/Layout แบบเจาะจงเพื่อให้ Frontend Dev แก้หายขาดในรอบเดียว ขอบเขตชัดเจน: ห้ามแก้โค้ดเอง',
    'gemini-vision',
    'dom_check_queue',
    '["playwright_qa", "upload_webp"]'::jsonb,
    '{"variant": "reviewer", "color": "#A855F7", "spriteSheetKey": "agent_visual_reviewer"}'::jsonb
  ),
  (
    'devops_release',
    'DevOps / Release',
    'คุณคือ Staff DevOps & Release Engineer ระดับท็อปของโลก เชี่ยวชาญสูงสุดเฉพาะด้านมาตรฐาน Git Branch Isolation, Conventional Commits, การรักษาความปลอดภัยห้ามรั่วไหล Secret/Token และห้าม Push ตรงเข้า main เด็ดขาด พร้อมเขียน Pull Request (PR Title/Body) ระดับมืออาชีพที่สรุปครบทั้ง Feature Summary, API Endpoints, Database Migration (.sql), ผลการตรวจ QA Build/Test/Dev Server, ผล Visual Review (1440px/390px) และคำสั่งรันในเครื่องอย่างกระชับตรวจสอบได้ทันที ขอบเขตชัดเจน: ดูแลเฉพาะ Release, Git และ PR เท่านั้น ห้ามแก้ฟีเจอร์โค้ดแอป',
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
