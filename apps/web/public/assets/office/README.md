# Poh-company Isometric Pixel Art Assets

โฟลเดอร์นี้เก็บไฟล์ภาพ **16-bit/32-bit Isometric Pixel Art** แบบแยกเลเยอร์สำหรับฉากห้องทำงาน PixiJS (`apps/web/src/features/office-canvas/`) โดยออกแบบให้เปลี่ยนภาพทับได้ทันทีโดยไม่ต้องแก้โค้ด และรองรับการเพิ่มธีมฐานใหม่ในอนาคต (Multi-Theme)

---

## โครงสร้างโฟลเดอร์

```text
apps/web/public/assets/office/
├── README.md
├── themes/
│   └── software-house/              # ธีมฐานหลัก (Poh Software House)
│       ├── theme.manifest.json      # เมทาดาตาธีม: tileSize, anchors, palette, decorPlacements
│       ├── base/
│       │   ├── floor-tile.png
│       │   ├── floor-tile-alt.png
│       │   ├── wall-left.png
│       │   └── wall-right.png
│       ├── furniture/
│       │   ├── desk-idle.png
│       │   ├── desk-working.png
│       │   └── desk-alert.png
│       └── props/
│           ├── server-rack.png
│           ├── plant.png
│           └── coffee-station.png
├── characters/                      # แยก 1 โฟลเดอร์ต่อ 1 ตำแหน่ง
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

## ขนาดพิกเซลและจุด Anchor มาตรฐาน

| หมวด | ไฟล์ | ขนาด (Width × Height) | Anchor (x, y) | หมายเหตุ |
| --- | --- | :---: | :---: | --- |
| **Base (พื้น)** | `floor-tile.png`, `floor-tile-alt.png` | `104 × 52` px | `(0.5, 0.5)` | อัตราส่วน Isometric 2:1 ตรงกับ `TILE_WIDTH`/`TILE_HEIGHT` |
| **Base (ผนัง)** | `wall-left.png`, `wall-right.png` | `56 × 96` px | `(0.5, 0.86)` | ผนังชิดขอบบนซ้าย-บนขวาของห้อง |
| **Furniture** | `desk-idle.png`, `desk-working.png`, `desk-alert.png` | `96 × 80` px | `(0.5, 0.68)` | โต๊ะทำงาน + จอคอมพิวเตอร์ 3 สถานะ |
| **Props** | `server-rack.png` | `64 × 88` px | `(0.5, 0.80)` | ตู้เซิร์ฟเวอร์มีไฟสถานะ |
| **Props** | `plant.png` | `48 × 64` px | `(0.5, 0.82)` | กระถางต้นไม้ประดับห้อง |
| **Props** | `coffee-station.png` | `64 × 76` px | `(0.5, 0.80)` | มุมกาแฟและตู้น้ำ |
| **Characters** | `idle.png`, `working.png`, `alert.png`, `walk.png` | `48 × 64` px | `(0.5, 0.85)` | พื้นหลังโปร่งใส (RGBA PNG) วางเท้าตรงกลางล่าง |
| **FX** | `shadow.png` | `40 × 20` px | `(0.5, 0.5)` | เงาใต้เท้า |
| **FX** | `handoff-package.png` | `24 × 24` px | `(0.5, 0.5)` | ซอง/แพ็กเกจตอนเดิน Handoff |
| **FX** | `bubble-working.png` | `32 × 24` px | `(0.5, 1.0)` | ไอคอนกำลังทำงานเหนือหัว |
| **FX** | `bubble-alert.png`, `bubble-done.png` | `28 × 28` px | `(0.5, 1.0)` | ไอคอนแจ้งเตือนและสำเร็จ |

> ทุก Texture ถูกบังคับโหลดด้วย `scaleMode = 'nearest'` ใน PixiJS เพื่อให้คมชัดระดับ Pixel-Perfect เมื่อซูมเข้า-ออก

---

## วิธีเปลี่ยนภาพเอง (Drop-in Replacement)

1. เตรียมภาพ Pixel Art แบบพื้นหลังโปร่งใส (`.png`) ให้มีขนาดและตำแหน่ง Anchor ใกล้เคียงตารางด้านบน
2. นำไปวางทับชื่อไฟล์เดิมได้เลย เช่น ต้องการเปลี่ยนตัวละคร Frontend Dev ให้วางทับใน:
   `apps/web/public/assets/office/characters/frontend_dev/{idle,working,alert,walk}.png`
3. รีเฟรชหน้าเว็บ ภาพใหม่จะถูกโหลดอัตโนมัติโดยไม่ต้องแก้โค้ด (หากไฟล์ใดหายไป ระบบจะ Fallback ไปใช้ตัวละคร `default/` หรือ Placeholder อย่างปลอดภัยไม่พัง)
4. หากต้องการรีเจนภาพมาตรฐานชุดเดิมทั้งหมดกลับมา สามารถรันคำสั่ง:
   ```bash
   pnpm --filter @poh-company/web assets:pixel
   ```

---

## วิธีเพิ่มธีมฐานใหม่ในอนาคต (Multi-Theme)

1. คัดลอกโฟลเดอร์ `themes/software-house/` เป็น `themes/<new-theme-id>/` (เช่น `themes/content-agency/`)
2. เปลี่ยนไฟล์ภาพใน `base/`, `furniture/`, `props/` และปรับ `id`, `name`, `palette`, `decorPlacements` ใน `themes/<new-theme-id>/theme.manifest.json`
3. เพิ่มการแมป `domain_type` หรือ `slug` → `<new-theme-id>` ใน `apps/web/src/features/office-canvas/office-theme-registry.ts` เพียงจุดเดียว
