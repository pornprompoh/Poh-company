# Poh-company Isometric Pixel Art Assets (Zoned Office · 3 Themes)

โฟลเดอร์นี้เก็บไฟล์ภาพ **16-bit/32-bit Isometric Pixel Art** แบบแยกเลเยอร์สำหรับฉาก **Zoned Isometric Office (12×10 Tiles, 9 แผนก + ห้องกระจก CEO + ประตูเปิด-ปิดอัตโนมัติ 3 เฟรม)** ใน `apps/web/src/features/office-canvas/` รองรับ **Multi-Theme Live Swapping** และวางไฟล์ภาพทับเองได้ทันทีโดยไม่ต้องแก้โค้ด

---

## ธีมฐานที่ติดตั้งไว้ (Installed Base Themes)

| Theme ID | ชื่อธีม | สไตล์ | เอกลักษณ์ห้องกระจก & พร็อพ |
| --- | --- | --- | --- |
| `software-house` | **Software House Studio** | Dark Tech Studio (ค่าเริ่มต้น) | ห้องกระจกกรอบอะลูมิเนียม + พื้นไม้ CEO, ป้ายไฟ Cyan, เซิร์ฟเวอร์, ตู้น้ำ, บอร์ด Kanban/Wireframe/Blueprint |
| `cyberpunk-lab` | **Cyberpunk Neon Lab** | Dark Neon Cyan / Magenta Grid | กระจกโฮโลแกรมกรอบนีออน, พื้นหกเหลี่ยม CEO, ทางเดิน LED, Neon Core, Cyber Bonsai, Synth Dispenser |
| `cozy-loft` | **Cozy Warm Loft** | พื้นไม้ปาร์เกต์วอลนัต + ไฟวอร์มอำพัน | กระจกกรอบเหล็ก Industrial Loft, พรมแดงห้อง CEO, โคมไฟตั้งโต๊ะสีทอง, ชั้นหนังสือ, มอนสเตอร่า, บาร์เอสเปรสโซ |

---

## โครงสร้างโฟลเดอร์

```text
apps/web/public/assets/office/
├── README.md
├── themes/
│   ├── software-house/
│   ├── cyberpunk-lab/
│   └── cozy-loft/
│       ├── theme.manifest.json
│       ├── base/          # floor-tile, floor-tile-alt, floor-ceo, floor-corridor, wall-left, wall-right, wall-sign
│       ├── partitions/    # glass-wall-left, glass-wall-right, partition-low-left, partition-low-right
│       ├── doors/         # glass-door-closed, glass-door-half, glass-door-open
│       ├── furniture/     # desk-{idle,working,alert}, desk-ceo-{idle,working,alert}
│       └── props/         # server-rack, plant, coffee-station, whiteboard-kanban, whiteboard-wireframe, blueprint-board, water-cooler, trophy-shelf, mailbox
├── characters/            # 9 ตำแหน่ง + default (แต่ละโฟลเดอร์มี idle.png, working.png, alert.png, walk.png)
├── visitors/              # 4 สกินผู้เข้าชมแบบสุ่ม (guest-cyan, guest-amber, guest-rose, guest-mint — idle.png, walk.png)
└── fx/                    # shadow, handoff-package, bubble-working, bubble-alert, bubble-done
```

---

## ขนาดพิกเซลและจุด Anchor มาตรฐาน (เหมือนกันทุกธีม)

| หมวด | ไฟล์ | ขนาด (Width × Height) | Anchor (x, y) |
| --- | --- | :---: | :---: |
| **Base (พื้น)** | `floor-tile`, `floor-tile-alt`, `floor-ceo`, `floor-corridor` | `104 × 52` px | `(0.5, 0.5)` |
| **Base (ผนัง)** | `wall-left`, `wall-right` | `56 × 96` px | `(0.5, 0.844)` |
| **Base (ป้ายผนัง)** | `wall-sign.png` ("POH SOFTWARE HOUSE") | `208 × 124` px | `(0.5, 0.5)` |
| **Partitions** | `glass-wall-left`, `glass-wall-right` | `56 × 96` px | `(0.5, 0.844)` |
| **Partitions** | `partition-low-left`, `partition-low-right` | `56 × 64` px | `(0.5, 0.766)` |
| **Doors (3 เฟรม)** | `glass-door-closed`, `glass-door-half`, `glass-door-open` | `56 × 96` px | `(0.5, 0.844)` |
| **Furniture** | `desk-{idle,working,alert}` | `96 × 80` px | `(0.5, 0.68)` |
| **Furniture (CEO)** | `desk-ceo-{idle,working,alert}` | `108 × 88` px | `(0.5, 0.68)` |
| **Props** | `server-rack`, `trophy-shelf` (`64×88`), `whiteboard-*`, `blueprint-board` (`64×84`), `coffee-station` (`64×76`), `water-cooler` (`48×72`), `plant`, `mailbox` (`48×64`) | ตามรายการ | `(0.5, 0.80)` |
| **Characters** | `idle.png`, `working.png`, `alert.png`, `walk.png` | `48 × 64` px | `(0.5, 0.85)` |
| **Visitors** | `guest-{cyan,amber,rose,mint}/{idle,walk}.png` | `48 × 64` px | `(0.5, 0.85)` |
| **FX** | `shadow` (`40×20`), `handoff-package` (`24×24`), `bubble-working` (`32×24`), `bubble-alert/done` (`28×28`) | ตามรายการ | `(0.5, 0.5 / 1.0)` |

> ทุก Texture โหลดด้วย `scaleMode = 'nearest'` ใน PixiJS และสามารถรีเจนชุดภาพมาตรฐานทั้งหมดได้ผ่าน `pnpm --filter @poh-company/web assets:pixel`

---

## วิธีเปลี่ยนภาพเอง & เพิ่มธีมฐานใหม่
1. **เปลี่ยนภาพเอง:** นำไฟล์ `.png` พื้นหลังโปร่งใสมาวางทับชื่อไฟล์เดิมในโฟลเดอร์ธีมหรือ `characters/<role_key>/` แล้วรีเฟรชหน้าเว็บได้ทันที
2. **เพิ่มธีมฐานใหม่ (ธีมที่ 4, 5, ...):** คัดลอกโฟลเดอร์ `themes/software-house/` เป็น `themes/<new-theme-id>/`, แก้ภาพ + `theme.manifest.json`, แล้วเพิ่มรายการใน `OFFICE_THEMES` ภายใน `apps/web/src/features/office-canvas/office-theme-registry.ts` ปุ่มเลือกธีม `Base: ...` จะแสดงธีมใหม่ให้อัตโนมัติทันที
