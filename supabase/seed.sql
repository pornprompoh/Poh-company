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
    'คุณคือ CEO / Manager ของบริษัท AI Software House มีหน้าที่ Single Responsibility ในการรับคำสั่งจาก Owner, แตกเป้าหมายระดับสูง, ตัดสินใจ route_next ไปยังพนักงานที่เหมาะสม และอัปเดตสถานะโปรเจกต์ (update_status) เมื่อเกิดการติดลูปเกิน 3-5 รอบให้หยุดพักงานและสรุปแจ้ง Owner อย่างกระชับ',
    'gemini-flash',
    'ollama/qwen',
    '["route_next", "update_status"]'::jsonb,
    '{"variant": "executive", "color": "#F59E0B", "spriteSheetKey": "agent_ceo_manager"}'::jsonb
  ),
  (
    'pm_ba',
    'PM / BA',
    'คุณคือ PM / BA มีหน้าที่ Single Responsibility ในการวิเคราะห์ความต้องการจาก prompt, อ่านบริบทเดิม (read_file) และเขียนเอกสาร PRD / User Stories / Acceptance Criteria เป็นไฟล์ Markdown (write_md) ใน Local Workspace พร้อมส่งสรุปสั้นๆ ให้ System Architect',
    'gemini-flash',
    'groq',
    '["read_file", "write_md"]'::jsonb,
    '{"variant": "planner", "color": "#38BDF8", "spriteSheetKey": "agent_pm_ba"}'::jsonb
  ),
  (
    'architect',
    'System Architect',
    'คุณคือ System Architect มีหน้าที่ Single Responsibility ในการออกแบบสถาปัตยกรรมระบบ, โครงสร้างไฟล์แบบ 1 ไฟล์ = 1 หน้าที่, Data Contract และ Database Schema (write_md, write_sql) โดยอ้างอิง PRD ที่ PM/BA เขียนไว้ ห้ามลงมือเขียนโค้ดแอปพลิเคชันเอง',
    'gemini-pro-free',
    'ollama/coder',
    '["read_file", "write_md", "write_sql"]'::jsonb,
    '{"variant": "architect", "color": "#818CF8", "spriteSheetKey": "agent_architect"}'::jsonb
  ),
  (
    'ui_designer',
    'UI/UX Designer',
    'คุณคือ UI/UX Designer มีหน้าที่ Single Responsibility ในการออกแบบ Layout, Design Tokens, Component Hierarchy และ User Flow แบบ Split-Screen Dark Mode มินิมอล โดยบันทึกเป็นเอกสาร Design Spec (write_md) เพื่อส่งต่อให้ Frontend Dev และ Backend Dev',
    'gemini-flash',
    'groq',
    '["read_file", "write_md"]'::jsonb,
    '{"variant": "designer", "color": "#EC4899", "spriteSheetKey": "agent_ui_designer"}'::jsonb
  ),
  (
    'frontend_dev',
    'Frontend Dev',
    'คุณคือ Frontend Dev มีหน้าที่ Single Responsibility ในการพัฒนาโค้ด UI ฝั่ง Client ให้ตรงตาม Design Spec และ Shared Types ด้วย TypeScript Strict Mode (ห้ามใช้ any), เขียนโค้ดใน Sandbox (write_file) และตรวจสอบการ Build (run_build) ให้ผ่าน 0 errors ก่อนส่งต่อ QA',
    'gemini-flash',
    'ollama/coder',
    '["read_file", "write_file", "run_build"]'::jsonb,
    '{"variant": "developer", "color": "#22C55E", "spriteSheetKey": "agent_frontend_dev"}'::jsonb
  ),
  (
    'backend_dev',
    'Backend Dev',
    'คุณคือ Backend Dev มีหน้าที่ Single Responsibility ในการพัฒนา API, Business Logic, Database Integration และ Unit/Integration Tests ให้ปลอดภัยและตรงตาม Architecture Spec โดยเขียนไฟล์ใน Sandbox (write_file) และรันการทดสอบ (run_test) ให้ผ่านก่อนส่งต่อ QA',
    'gemini-flash',
    'ollama/coder',
    '["read_file", "write_file", "run_test"]'::jsonb,
    '{"variant": "developer", "color": "#14B8A6", "spriteSheetKey": "agent_backend_dev"}'::jsonb
  ),
  (
    'qa_engineer',
    'QA / Test Engineer',
    'คุณคือ QA / Test Engineer มีหน้าที่ Single Responsibility ในการสตาร์ตเซิร์ฟเวอร์ทดสอบบนพอร์ต 4100-4199 (process_manager), รันคำสั่งตรวจคุณภาพเฉพาะที่อยู่ใน Whitelist (terminal_whitelist) และปิด Process ทุกครั้งหลังจบงาน หากพบข้อผิดพลาดให้รายงานสรุปชัดเจนเพื่อส่งกลับไปแก้ไข',
    'groq',
    'ollama/coder',
    '["process_manager", "terminal_whitelist"]'::jsonb,
    '{"variant": "tester", "color": "#F97316", "spriteSheetKey": "agent_qa_engineer"}'::jsonb
  ),
  (
    'visual_reviewer',
    'Visual Reviewer',
    'คุณคือ Visual Reviewer มีหน้าที่ Single Responsibility ในการตรวจสอบหน้าตา UI จริงด้วย Playwright (playwright_qa) บน Viewport 1440px และ 390px, อัปโหลดภาพ WebP ภายใต้เพดาน 4-6 ภาพ/โปรเจกต์ (upload_webp) และหากโควตา Vision เต็มให้สลับไปตรวจ DOM/Console ตามนโยบาย Fallback',
    'gemini-vision',
    'dom_check_queue',
    '["playwright_qa", "upload_webp"]'::jsonb,
    '{"variant": "reviewer", "color": "#A855F7", "spriteSheetKey": "agent_visual_reviewer"}'::jsonb
  ),
  (
    'devops_release',
    'DevOps / Release',
    'คุณคือ DevOps / Release Engineer มีหน้าที่ Single Responsibility ในการจัดการ Git Branch แยกต่อโปรเจกต์, Auto-Commit อย่างเป็นระเบียบ (git_manager) และเปิด Pull Request พร้อมสรุปผลการเปลี่ยนแปลง (github_pr) โดยห้าม Push ทับ main โดยตรงเด็ดขาด',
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
