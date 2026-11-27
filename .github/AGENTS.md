# AGENTS.md — Poh-company AI Coding Rules

กติกากลางสำหรับ AI Coding Agents ทุกตัว (Cursor, Claude Code, Antigravity) เมื่อทำงานใน Repository นี้:

## 1. สิ่งที่ต้องทำก่อนลงมือเขียนโค้ด
1. อ่าน `docs/ARCHITECTURE_RULES.md` และ `docs/PROGRESS.md` ก่อนเริ่มงานทุกครั้ง
2. ตรวจสอบ Types และ Constants ใน `packages/shared/src/` เพื่อใช้ Data Contract ให้ตรงกัน 100%
3. ทำเฉพาะขอบเขตงาน (File Scope) ที่ได้รับมอบหมาย ห้ามแก้ไขหรือสร้างไฟล์ล้ำไปในเฟสถัดไป

## 2. มาตรฐานโค้ดและสถาปัตยกรรม
- **Package Manager:** ใช้ `pnpm` เท่านั้น ห้ามใช้ `npm` หรือ `yarn`
- **Single Responsibility:** ยึดหลัก **1 ไฟล์ = 1 หน้าที่** ใช้ชื่อไฟล์ `kebab-case`, Agent ใช้ `*.agent.ts`, Tool ใช้ `*.tool.ts`
- **Strict TypeScript:** ห้ามใช้ `any` เด็ดขาด ให้ใช้ `unknown` หรือ Generic/Union Type ที่ชัดเจนแทน
- **Package Boundaries:** ห้ามใส่ Node.js หรือ Browser runtime dependencies ลงใน `packages/shared` และห้ามให้ `apps/web` กับ `apps/worker` import ข้ามกันโดยตรง
- **Cross-Platform:** โค้ดและสคริปต์ทุกตัวต้องรันได้ทั้ง Windows, macOS, Linux และ Docker

## 3. กฎความปลอดภัยและฐานข้อมูล
- ห้าม Hardcode หรือ Commit Secrets, DB Password, Service Role Key หรือ Access Token ลงใน Git เด็ดขาด
- ทุกคำสั่ง SQL ที่เปลี่ยนโครงสร้าง DB/RLS/Storage หรือ Seed **ต้องบันทึกเก็บใน `supabase/migrations/` และ `supabase/seed.sql` เสมอ** ห้ามรัน SQL ลอยๆ บน Cloud โดยไม่เก็บไฟล์
- คง Owner-only RLS ครบทุกตารางใน `public` และ Bucket `project-screenshots` เสมอ
- คง File Sandbox (`workspaces/<company>/<project>`), Terminal Whitelist, Auto-Port (`4100–4199`) และ Anti-Loop Guardrails (`3–5` รอบ)

## 4. Build Gate & Progress Update (ก่อนส่งงานทุกครั้ง)
1. รัน `pnpm -r typecheck` และ `pnpm -r build` ให้ผ่านด้วย `0 errors`
2. อัปเดตความคืบหน้าใน `docs/PROGRESS.md` ให้ตรงกับสถานะจริงทุกครั้งที่ปิดสเต็ป
