# Poh-company Isometric Pixel Art Assets

โฟลเดอร์นี้เก็บไฟล์ภาพ **16-bit/32-bit Isometric Pixel Art** แบบแยกเลเยอร์สำหรับฉากห้องทำงาน PixiJS (`apps/web/src/features/office-canvas/`) รองรับระบบ **Multi-Theme Live Swapping** และสามารถนำภาพที่วาดเองมาวางทับได้ทันทีโดยไม่ต้องแก้โค้ด

---

## ธีมฐานที่ติดตั้งไว้ (Installed Base Themes)

| Theme ID | ชื่อธีม | สไตล์ | รายละเอียดพร็อพ (`props/`) |
| --- | --- | --- | --- |
| `software-house` | **Software House Studio** | Dark Tech Studio (ค่าเริ่มต้น) | ตู้เซิร์ฟเวอร์, ต้นไม้กระถางขาว, มุมกาแฟ + ตู้น้ำ |
| `cyberpunk-lab` | **Cyberpunk Neon Lab** | Dark Neon Cyan / Magenta Grid + จอ Holo | Neon Core Monolith, Cyber Bonsai, Synth Dispenser |
| `cozy-loft` | **Cozy Warm Loft** | พื้นไม้ปาร์เกต์วอลนัตเข้ม + ไฟวอร์มอำพัน | ชั้นหนังสือไม้สตูดิโอ, มอนสเตอร่ากระถางดินเผา, บาร์เอสเปรสโซ |

---

## โครงสร้างโฟลเดอร์

```text
apps/web/public/assets/office/
├── README.md
├── themes/
│   ├── software-house/              # theme.manifest.json + base/ + furniture/ + props/
│   ├── cyberpunk-lab/               # theme.manifest.json + base/ + furniture/ + props/
│   └── cozy-loft/                   # theme.manifest.json + base/ + furniture/ + props/
├── characters/                      # แยก 1 โฟลเดอร์ต่อ 1 ตำแหน่ง (แชร์ข้ามทุกธีม)
│   ├── ceo_manager/                 # idle.png, working.png, alert.png, walk.png
│   ├── pm_ba/
│   ├── architect/
│   ├── ui_designer/
│   ├── frontend_dev/
│   ├── backend_dev/
│   ├── qa_engineer/
│   ├── visual_reviewer/
│   ├── devops_release/
│   └── default/                     # Fallback สำหรับ Custom Agent จาก Agent Pool
└── fx/
    ├── shadow.png
    ├── handoff-package.png
    ├── bubble-working.png
    ├── bubble-alert.png
    └── bubble-done.png
```

---

## ขนาดพิกเซลและจุด Anchor มาตรฐาน (เหมือนกันทุกธีม)

| หมวด | ไฟล์ | ขนาด (Width × Height) | Anchor (x, y) | หมายเหตุ |
| --- | --- | :---: | :---: | --- |
| **Base (พื้น)** | `floor-tile.png`, `floor-tile-alt.png` | `104 × 52` px | `(0.5, 0.5)` | อัตราส่วน Isometric 2:1 ตรงกับ `TILE_WIDTH`/`TILE_HEIGHT` |
| **Base (ผนัง)** | `wall-left.png`, `wall-right.png` | `56 × 96` px | `(0.5, 0.86)` | ผนังชิดขอบบนซ้าย-บนขวาของห้อง |
| **Furniture** | `desk-idle.png`, `desk-working.png`, `desk-alert.png` | `96 × 80` px | `(0.5, 0.68)` | โต๊ะทำงาน + จอคอมพิวเตอร์ 3 สถานะ |
| **Props** | `server-rack.png` | `64 × 88` px | `(0.5, 0.80)` | พร็อพแนวตั้งหลัก (Server / Neon Core / Bookshelf) |
| **Props** | `plant.png` | `48 × 64` px | `(0.5, 0.82)` | ต้นไม้ประดับห้องตามธีม |
| **Props** | `coffee-station.png` | `64 × 76` px | `(0.5, 0.80)` | มุมเครื่องดื่มตามธีม |
| **Characters** | `idle.png`, `working.png`, `alert.png`, `walk.png` | `48 × 64` px | `(0.5, 0.85)` | พื้นหลังโปร่งใส (RGBA PNG) วางเท้าตรงกลางล่าง |
| **FX** | `shadow.png` | `40 × 20` px | `(0.5, 0.5)` | เงาใต้เท้า |
| **FX** | `handoff-package.png` | `24 × 24` px | `(0.5, 0.5)` | ซอง/แพ็กเกจตอนเดิน Handoff |
| **FX** | `bubble-working.png` | `32 × 24` px | `(0.5, 1.0)` | ไอคอนกำลังทำงานเหนือหัว |
| **FX** | `bubble-alert.png`, `bubble-done.png` | `28 × 28` px | `(0.5, 1.0)` | ไอคอนแจ้งเตือนและสำเร็จ |

> ทุก Texture ถูกบังคับโหลดด้วย `scaleMode = 'nearest'` ใน PixiJS เพื่อให้คมชัดระดับ Pixel-Perfect เมื่อซูมเข้า-ออก และสลับธีมสดๆ ได้โดยไม่รีเซ็ตกล้องหรือแอนิเมชัน

---

## วิธีเปลี่ยนภาพเอง (Drop-in Replacement)

1. เตรียมภาพ Pixel Art แบบพื้นหลังโปร่งใส (`.png`) ให้มีขนาดและตำแหน่ง Anchor ตามตารางด้านบน
2. นำไปวางทับชื่อไฟล์เดิมได้เลย เช่น เปลี่ยนโต๊ะในธีม Cyberpunk Lab ที่ `themes/cyberpunk-lab/furniture/desk-working.png` หรือเปลี่ยนตัวละครที่ `characters/frontend_dev/{idle,working,alert,walk}.png`
3. รีเฟรชหน้าเว็บ ภาพใหม่จะแสดงอัตโนมัติ (หากต้องการรีเจนภาพมาตรฐานทั้ง 3 ธีมกลับมา ให้รัน `pnpm --filter @poh-company/web assets:pixel`)

---

## วิธีเพิ่มธีมฐานใหม่ในอนาคต (ธีมที่ 4, 5, ...)

1. คัดลอกโฟลเดอร์ `themes/software-house/` เป็น `themes/<new-theme-id>/`
2. เปลี่ยนไฟล์ภาพใน `base/`, `furniture/`, `props/` และแก้ `id`, `name`, `palette` ใน `theme.manifest.json`
3. เพิ่มรายการธีมใหม่ลงใน `OFFICE_THEMES` ใน `apps/web/src/features/office-canvas/office-theme-registry.ts` — ปุ่มเปลี่ยนธีมบนหน้าเว็บ (`ThemeSwitcher`) จะโชว์ธีมใหม่ให้อัตโนมัติทันที
