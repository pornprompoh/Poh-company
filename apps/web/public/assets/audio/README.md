# Poh-company Multi-Theme Pixel Audio Assets

โฟลเดอร์นี้เก็บไฟล์เสียง **16-bit Mono PCM `.wav` (22050 Hz)** ที่สังเคราะห์ภายในโปรเจกต์ทั้งหมดด้วย Pure Node.js โดยจัดโครงสร้างแยกตามธีมฐานเหมือนฝั่งรูปภาพ (`public/assets/office/`) เพื่อให้หาง่าย, เปลี่ยนไฟล์ทับเองได้ทันที และรองรับการเพิ่มธีมเสียงใหม่ในอนาคต

---

## โครงสร้างโฟลเดอร์

```text
apps/web/public/assets/audio/
├── README.md
├── themes/
│   ├── software-house/        # โทน Clean Tech Studio (ค่าเริ่มต้น)
│   ├── cyberpunk-lab/         # โทน Synthwave Neon Sci-Fi
│   └── cozy-loft/             # โทน Warm Lo-Fi Rhodes / Marimba
│       ├── audio.manifest.json
│       ├── intro/
│       │   └── startup-intro.wav
│       ├── agents/
│       │   ├── agent-working.wav
│       │   ├── handoff-send.wav
│       │   ├── handoff-receive.wav
│       │   └── agent-alert.wav
│       ├── tasks/
│       │   ├── task-queued.wav
│       │   ├── task-done.wav
│       │   ├── task-failed.wav
│       │   └── task-stopped.wav
│       └── environment/
│           ├── door-open.wav
│           ├── door-close.wav
│           └── theme-switch.wav
└── ui/
    ├── button-click.wav
    └── toggle-sound.wav
```

---

## รายการ Sound Cue ทั้งหมด

| Cue Key | Relative Path | จังหวะที่เล่น |
| --- | --- | --- |
| `intro` | `intro/startup-intro.wav` | เปิดเว็บเข้าครั้งแรกต่อเซสชัน (เปิด/ปิดแยกได้ใน Settings) |
| `agent:working` | `agents/agent-working.wav` | พนักงานเริ่มทำงาน / พิมพ์งาน |
| `handoff:send` | `agents/handoff-send.wav` | พนักงานเริ่มเดินส่งซองงานออก (`agent:handoff`) |
| `handoff:receive` | `agents/handoff-receive.wav` | พนักงานเดินถือซองถึงโต๊ะปลายทางส่งมอบงาน |
| `agent:alert` | `agents/agent-alert.wav` | พนักงานแจ้งเตือน / ชนเพดานลูป |
| `task:queued` | `tasks/task-queued.wav` | สั่งสร้างโปรเจกต์ใหม่ หรือส่ง Revision เข้าคิว |
| `task:done` | `tasks/task-done.wav` | โปรเจกต์เสร็จสมบูรณ์ครบวงจร |
| `task:failed` | `tasks/task-failed.wav` | โปรเจกต์ล้มเหลว (`status = failed`) |
| `task:stopped` | `tasks/task-stopped.wav` | กด Pause หรือโปรเจกต์หยุดพัก (`status = paused`) |
| `door:open` | `environment/door-open.wav` | ประตูห้องกระจก CEO เลื่อนเปิดอัตโนมัติ |
| `door:close` | `environment/door-close.wav` | ประตูห้องกระจก CEO เลื่อนปิดอัตโนมัติ |
| `theme:switch` | `environment/theme-switch.wav` | กดสลับธีมฐานบนฉาก PixiJS |
| `ui:click` | `ui/button-click.wav` | เสียงคลิก UI สั้นๆ |
| `ui:toggle` | `ui/toggle-sound.wav` | เสียงสลับปุ่มเปิด/ปิดเสียง |

---

## วิธีเปลี่ยนไฟล์เสียงเอง & เพิ่มธีมเสียงใหม่
1. **เปลี่ยนเสียงเอง (Drop-in):** นำไฟล์ `.wav` (แนะนำ 16-bit PCM, 22050 Hz หรือ 44100 Hz) มาวางทับชื่อไฟล์เดิมได้เลย เช่น เปลี่ยนเสียงอินโทรของธีมหลักที่ `themes/software-house/intro/startup-intro.wav` แล้วรีเฟรชหน้าเว็บ
2. **รีเจนชุดเสียงมาตรฐานกลับมา:** รัน `pnpm --filter @poh-company/web assets:audio`
3. **เพิ่มธีมเสียงใหม่ในอนาคต:** คัดลอกโฟลเดอร์ `themes/software-house/` เป็น `themes/<new-theme-id>/` ให้ชื่อตรงกับ `OfficeThemeId` ใน `office-theme-registry.ts` ระบบจะโหลดเสียงของธีมใหม่อัตโนมัติทันที
