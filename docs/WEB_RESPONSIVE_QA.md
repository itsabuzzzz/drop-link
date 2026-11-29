# DropLink Web Responsive & Permissions QA Checklist

**Honesty & Verification Policy:**  
Headless Chromium / Playwright and physical iOS/Android hardware are **not** available in this offline build sandbox. Therefore, this checklist accurately separates **verified build/CSS/unit-test checks** from **manual/browser viewport QA pending execution on live browsers and physical devices**.

---

## 1. Official Brand Asset Mapping
- **Source Official Asset:** `app/src/main/res/drawable/ic_droplink_foreground_1795802324969.jpg` (`1024×1024` Liquid Glass squircle tile with overlapping frosted droplets and electric-blue up/down DropLink arrows).
- **Reused Web Assets Derived Directly From Source (Proportions & Colors Preserved):**
  - `web/public/droplink-logo.png` (`512×512` RGBA transparent squircle — PWA `"purpose": "any"`, About branding)
  - `web/public/droplink-logo-192.png` (`192×192` RGBA transparent squircle — persistent Header logo, Boot/Loading screen logo, PWA `"purpose": "any"`)
  - `web/public/favicon-32.png` & `web/public/favicon-64.png` (browser tab favicons)
  - `web/public/apple-touch-icon.png` (`180×180` opaque official icon — iOS Safari Home Screen)
  - `web/public/icon-192.png` & `web/public/icon-512.png` (full-bleed official icons — PWA `"purpose": "maskable"`)

---

## 2. Responsive Breakpoints & Aspect Ratios Implemented (`web/src/styles.css`)
- **Base Mobile Portrait (`< 600px`):** Single-column stacked layout, `14px` safe-area-aware padding, `min-height: 48px` touch targets, full-width primary CTAs, compact bottom navigation bar, persistent top header with official logo + connection pill + Settings button, `overflow-wrap: anywhere` for long filenames.
- **Side-by-Side Hero Actions (`>= 600px`):** Send Files & Receive Files cards sit in a 2-column CSS Grid (`repeat(2, minmax(0, 1fr))`).
- **Tablet & Secondary Split (`>= 720px`):** `home-secondary` and `settings-grid` switch to 2 columns (`Same-Wi-Fi Privacy` + `Shortcuts & Support`; `Browser Permissions` + `Device & About`).
- **Desktop & Landscape Tablet Navigation (`>= 860px`):** Top inline segmented navigation (`.top-nav`) replaces `.bottom-nav` inside the centered header.
- **2-Column Send & Receive Workspaces (`>= 900px`):** `.workspace-grid` splits file/QR/capability panels cleanly (`minmax(0, 1.12fr) minmax(0, 0.88fr)`), capped at `max-width: 1080px` so 1920×1080 and 2560×1440 ultrawides stay balanced instead of stretching like a mobile screen.
- **Component Aspect Ratios:** `.brand-logo`, `.boot-logo`, `.brand-about-logo` enforce `aspect-ratio: 1 / 1; object-fit: contain;`; `.scanner-box` uses `aspect-ratio: 4 / 3; max-height: min(320px, 46dvh);` without locking the page orientation or full viewport ratio.

---

## 3. Target Viewport Matrix

| Device Category | Test Viewport | Expected Layout Behavior | Sandbox Status |
|---|---|---|---|
| Desktop | `1920 × 1080` (16:9) | Centered `1080px` shell, top nav, 2-column Home & Workspaces | CSS verified; live browser screenshot **Pending** |
| Desktop | `1366 × 768` (16:9) | Top nav, 2-column Home & Workspaces fit without horizontal scroll | CSS verified; live browser screenshot **Pending** |
| Laptop | `1280 × 720` (16:9) | Top nav, bounded scanner `max-height: 46dvh` prevents vertical cutoff | CSS verified; live browser screenshot **Pending** |
| Tablet landscape | `1024 × 768` (4:3) | Top nav + 2-column `.workspace-grid` | CSS verified; live browser screenshot **Pending** |
| Tablet portrait | `768 × 1024` (3:4) | 2-column Home cards & Settings grid, bottom mobile nav | CSS verified; live browser screenshot **Pending** |
| Small tablet | `600 × 960` | 2-column Home action cards, 1-column workspace cards | CSS verified; live browser screenshot **Pending** |
| Mobile portrait | `390 × 844` (9:16) | Stacked cards, iPhone safe-area padding, bottom nav | CSS verified; live browser screenshot **Pending** |
| Mobile portrait | `360 × 640` (9:16) | Wrapped header actions, 48px touch targets, zero overflow | CSS verified; live browser screenshot **Pending** |
| Large mobile | `430 × 932` (9:16) | Balanced spacing, full-width CTAs, bottom nav | CSS verified; live browser screenshot **Pending** |

---

## 4. Physical Device & Live Browser Scenarios Pending Hardware QA
- Portrait-to-landscape rotation on physical Android phone, iPhone, and iPad.
- 200% desktop browser zoom & split-screen window resizing (`Chrome`, `Edge`, `Firefox`, `macOS Safari`).
- Live camera permission Allow / Deny & rear camera `facingMode: environment` QR scanning on Android Chrome and iPhone Safari.
- Live Private Network Access prompt & Mixed-Content direct-link flow from `https://itsabuzzzz.github.io/Drop-link-/`.
- Light & Dark theme visual contrast verification + long-filename wrapping across real devices.
