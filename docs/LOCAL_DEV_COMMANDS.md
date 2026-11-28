# Poh-company — Local Development & Ollama Commands

คู่มือรวมคำสั่งสำหรับรันระบบ **Poh-company** บนเครื่อง Local และการใช้งาน **Ollama Local (ฟรี 100%)**

---

## 1. เตรียมความพร้อมก่อนรัน (ทำครั้งแรก)

```bash
# ตรวจสอบว่าอยู่บน branch dev
git branch

# ติดตั้ง Dependencies ทั้ง Monorepo (ใช้ pnpm เท่านั้น)
pnpm install
```

ตรวจสอบไฟล์ Environment (ทั้ง 2 ไฟล์ถูกกันไว้ใน `.gitignore` ไม่ถูก Commit ขึ้น Git):
- **Worker:** `apps/worker/.env` (อ้างอิงจาก `apps/worker/.env.example`) — ต้องมี `SUPABASE_URL` และ `SUPABASE_SERVICE_ROLE_KEY`
- **Web:** `apps/web/.env.local` (อ้างอิงจาก `apps/web/.env.example`) — ต้องมี `VITE_SUPABASE_URL` และ `VITE_SUPABASE_ANON_KEY`

---

## 2. คำสั่งรันและจัดการ Ollama Local (ฟรี 100%)

> **Zero-Cost Guardrail:** Worker ของ Poh-company บังคับให้ใช้ `OLLAMA_BASE_URL` เฉพาะเครื่อง Local/Private LAN เท่านั้น (`http://127.0.0.1:11434`) และกรองโมเดลแบบ Cloud (`:cloud` / `-cloud`) ทิ้งอัตโนมัติ เพื่อป้องกันค่าใช้จ่ายโดยไม่ตั้งใจ

### 2.1 สตาร์ตและตรวจสอบสถานะ Ollama
```bash
# เช็กเวอร์ชัน Ollama
ollama --version

# สตาร์ต Ollama Server บนเครื่อง (กรณีไม่ได้เปิดแอป Ollama Desktop ไว้)
ollama serve

# ดูรายชื่อโมเดล Local ที่โหลดไว้ในเครื่องแล้ว
ollama list

# ดูโมเดลที่กำลังโหลดค้างอยู่ใน RAM/VRAM ตอนนี้
ollama ps
```

ตรวจสอบ Endpoint ที่ Worker ใช้ตรวจจับโมเดล (PowerShell):
```powershell
Invoke-RestMethod http://127.0.0.1:11434/api/tags | ConvertTo-Json -Depth 3
```

### 2.2 โหลดโมเดล Local ฟรีที่แนะนำสำหรับ Poh-company
*(เลือกขนาดตาม RAM/VRAM ของเครื่อง — หลีกเลี่ยงชื่อที่ลงท้ายด้วย `:cloud` หรือ `-cloud`)*

```bash
# โมเดลเขียนโค้ด (Fallback สำหรับ Architect, Frontend Dev, Backend Dev, QA)
ollama pull qwen2.5-coder:7b

# โมเดลทั่วไป / สรุปงาน (Fallback สำหรับ CEO / Manager)
ollama pull qwen2.5:7b

# โมเดลขนาดเบา ประหยัด RAM (Fallback สำหรับ DevOps / งานเบา)
ollama pull llama3.2:3b
```

### 2.3 ทดสอบ / หยุด / ลบโมเดล
```bash
# ทดสอบคุยกับโมเดลใน Terminal (พิมพ์ /bye เพื่อออก)
ollama run qwen2.5-coder:7b

# สั่งหยุดโมเดลเพื่อคืน RAM/VRAM
ollama stop qwen2.5-coder:7b

# ลบโมเดลที่ไม่ใช้งานออกจากเครื่อง
ollama rm <model-name>
```

---

## 3. คำสั่งรัน Poh-company แบบ Local

เปิดแยก **2 Terminals** ที่รากโฟลเดอร์ `D:\Project\Poh-company`:

### Terminal 1 — รัน Headless Worker (ส่ง Heartbeat + เช็กโมเดล Ollama)
```bash
pnpm --filter @poh-company/worker dev
```
- เมื่อรันสำเร็จจะแสดง `[heartbeat] Worker "local-pc-01" -> online (local models: ...)`
- กด **`Ctrl+C`** เพื่อปิดแบบ Graceful Shutdown (Worker จะสลับสถานะใน Supabase เป็น `offline` ให้อัตโนมัติ)

### Terminal 2 — รัน Web Dashboard (`http://localhost:5173`)
```bash
pnpm --filter @poh-company/web dev
```
- เปิดเบราว์เซอร์ที่ `http://localhost:5173`
- ล็อกอินด้วย Google Account เจ้าของ (`poh17449@gmail.com`) จะเห็นการ์ด Worker เปลี่ยนไฟเป็น **Online** พร้อมรายชื่อโมเดล Ollama แบบ Realtime

---

## 4. คำสั่ง Build Gate & ตรวจสอบ Monorepo

รันก่อน Commit ทุกครั้งเพื่อเช็กความถูกต้องทั้ง 3 แพ็กเกจ (`shared`, `worker`, `web`):

```bash
# ตรวจ TypeScript Strict Mode ทั้ง Monorepo (ต้อง 0 errors)
pnpm -r typecheck

# Build ทั้ง Monorepo
pnpm -r build

# Build เฉพาะแพ็กเกจ
pnpm --filter @poh-company/shared build
pnpm --filter @poh-company/worker build
pnpm --filter @poh-company/web build

# ล้างโฟลเดอร์ dist/ ทั้งหมด
pnpm -r run clean
```

---

## 5. คำสั่งรัน Worker แบบ Production / Docker (สำหรับ VPS 24/7)

```bash
# รันจากไฟล์ที่ Build แล้วโดยตรง (ไม่ต้องใช้ tsx)
pnpm --filter @poh-company/worker start

# Build Docker Image จากราก Monorepo
docker build -f apps/worker/Dockerfile -t poh-company-worker .

# รัน Container พร้อมส่งไฟล์ .env และเชื่อม Ollama บนเครื่อง Host
docker run --rm --env-file apps/worker/.env ^
  -e OLLAMA_BASE_URL=http://host.docker.internal:11434 ^
  poh-company-worker
```

---

## 6. คำสั่ง Git Workflow (ทำงานบน branch `dev`)

```bash
# ตรวจสอบสถานะไฟล์ (ต้องไม่มี .env, .env.local หรือ .vercel หลุดเข้ามา)
git status

# Commit และ Push งานขึ้น branch dev
git add .
git commit -m "feat: <สรุปการเปลี่ยนแปลง>"
git push origin dev
```
