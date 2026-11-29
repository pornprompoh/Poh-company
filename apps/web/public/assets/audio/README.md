# Poh-company Multi-Theme Pixel Audio & BGM Assets

โฟลเดอร์นี้เก็บไฟล์เสียง **16-bit Mono PCM `.wav` (22050 Hz)** ที่สังเคราะห์ภายในโปรเจกต์ทั้งหมดด้วย Pure Node.js โดยจัดโครงสร้างแยกชัดเจนระหว่าง **เพลงประกอบ (BGM)**, **SFX แยกตามธีมฐาน** และ **UI SFX** เพื่อให้หาง่าย, เปลี่ยนไฟล์ทับเองได้ทันที และเพิ่มเพลงหรือธีมใหม่ได้ในอนาคต

---

## โครงสร้างโฟลเดอร์

```text
apps/web/public/assets/audio/
├── README.md
├── bgm/                             # เพลงประกอบแบบ Bar-Aligned Seamless Loop
│   ├── bgm.manifest.json
│   ├── studio-focus.wav             # Studio Focus — Chill 16-bit Tech Lo-Fi (96 BPM)
│   ├── neon-nightshift.wav          # Neon Nightshift — Smooth Synthwave Night (100 BPM)
│   └── warm-coffee-loft.wav         # Warm Coffee Loft — Cozy Warm Lo-Fi (84 BPM)
├── themes/
│   ├── software-house/              # โทน Clean Tech Studio (ค่าเริ่มต้น)
│   ├── cyberpunk-lab/               # โทน Synthwave Neon Sci-Fi
│   └── cozy-loft/                   # โทน Warm Lo-Fi Rhodes / Marimba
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
│           ├── theme-switch.wav
│           ├── footstep-wood.wav
│           ├── footstep-tile.wav
│           ├── interact-buff.wav
│           ├── interact-greet.wav
│           ├── warp-in.wav
│           ├── warp-out.wav
│           └── mailbox-send.wav
└── ui/
    ├── button-click.wav
    └── toggle-sound.wav
```

---

## เพลงประกอบ (Background Music / BGM)

| Track ID | Title | Mood | BPM | Loop Length | File |
| --- | --- | --- | --- | --- | --- |
| `studio-focus` | Studio Focus | Chill 16-bit Tech Lo-Fi | 96 | 20.0s (8 bars) | `bgm/studio-focus.wav` |
| `neon-nightshift` | Neon Nightshift | Smooth Synthwave Night | 100 | 19.2s (8 bars) | `bgm/neon-nightshift.wav` |
| `warm-coffee-loft` | Warm Coffee Loft | Cozy Warm Lo-Fi | 84 | 22.86s (8 bars) | `bgm/warm-coffee-loft.wav` |

- เล่นวนต่อเนื่องแบบ **Gapless Loop** ข้ามทุกหน้า (`Dashboard`, `CompanyRoom`, `Settings`) ผ่าน Web Audio API
- เลือกเปลี่ยนเพลง, เปิด/ปิด BGM และปรับระดับเสียงแยกจาก SFX ได้ที่หน้า `Settings` (และปิดเสียงรวมทั้งหมดได้จากปุ่มลำโพงบน Topbar)

---

## รายการ Sound Cue (SFX) ทั้งหมด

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
| `footstep:wood` | `environment/footstep-wood.wav` | เสียงฝีเท้าพื้นไม้ (ห้อง CEO หรือธีม Cozy Loft) |
| `footstep:tile` | `environment/footstep-tile.wav` | เสียงฝีเท้าพื้นกระเบื้อง/พื้นเรียบโถงออฟฟิศ |
| `interact:buff` | `environment/interact-buff.wav` | กด `[E]` ดื่มกาแฟ/น้ำ รับบัฟเดินไวชั่วคราว |
| `interact:greet` | `environment/interact-greet.wav` | กด `[E]` หรือเดินชนทักทายเพื่อนร่วมงาน |
| `warp:in` | `environment/warp-in.wav` | ผู้เข้าชม (`Visitor`) วาปเข้ามาในฐานออฟฟิศ |
| `warp:out` | `environment/warp-out.wav` | ผู้เข้าชม (`Visitor`) วาปออกจากฐานออฟฟิศ |
| `mailbox:send` | `environment/mailbox-send.wav` | ผู้เข้าชมส่งข้อเสนอแนะลงกล่องจดหมาย (`Mailbox`) สำเร็จ |
| `ui:click` | `ui/button-click.wav` | เสียงคลิก UI สั้นๆ |
| `ui:toggle` | `ui/toggle-sound.wav` | เสียงสลับปุ่มเปิด/ปิดเสียง |

---

## วิธีเปลี่ยนไฟล์เสียง/เพลงเอง & เพิ่มรายการใหม่
1. **เปลี่ยนไฟล์เพลง BGM เอง (Drop-in):** นำไฟล์ `.wav` (แนะนำแบบ Seamless Loop 16-bit PCM) มาวางทับไฟล์เดิมใน `bgm/` เช่น `bgm/studio-focus.wav` แล้วรีเฟรชหน้าเว็บ
2. **เพิ่มเพลง BGM ใหม่:** วางไฟล์ `.wav` ใหม่ใน `bgm/` แล้วเพิ่มเมทาดาตาใน `apps/web/src/features/sound-fx/bgm-registry.ts` (และอัปเดต `bgm/bgm.manifest.json`)
3. **เปลี่ยนเสียง SFX เอง (Drop-in):** นำไฟล์ `.wav` มาวางทับชื่อไฟล์เดิมใน `themes/<theme-id>/...` แล้วรีเฟรชหน้าเว็บ
4. **รีเจนชุดเสียงและเพลงมาตรฐานกลับมา:** รัน `pnpm --filter @poh-company/web assets:audio`
5. **เพิ่มธีมเสียง SFX ใหม่ในอนาคต:** คัดลอกโฟลเดอร์ `themes/software-house/` เป็น `themes/<new-theme-id>/` ให้ชื่อตรงกับ `OfficeThemeId` ใน `office-theme-registry.ts` ระบบจะโหลดเสียงของธีมใหม่อัตโนมัติทันที
