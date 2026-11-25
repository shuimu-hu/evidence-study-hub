# Elite UI Craft Skill (Synthesized from Top Community Skills)

Synthesized from:
- **`pbakaus/impeccable`** (Anti-Slop Design System, Surface Modes, OKLCH Tinted Neutrals, Zero Card-in-Card)
- **`emilkowalski/skills`** (`emil-design-eng` & `animations.dev`: `--ease-out`, `<220ms`, `scale(0.97)` active feedback, origin-aware popovers)
- **`jakubkrehel/make-interfaces-feel-better`** (`interfaces.dev`: Concentric Radius `Outer = Inner + Padding`, Layered Translucent Shadows, Optical Alignment, Tabular Numerals)
- **`Leonxlnx/taste-skill`** (Anti-Slop Banned Rules, Asymmetric Editorial Hierarchy, Zero Fake Div Mockups)

## 1. Strict Banned List (AI-Slop Zero Tolerance)
- NO purple/blue/cyan glowing mesh orbs or conic-gradient neon borders.
- NO cards nested inside cards (avoid heavy borders around boxes inside boxes).
- NO uniform 3x2 / 4-column SaaS card grids with identical rounded-square icon tiles on top.
- NO fake product UI mockups assembled out of decorative HTML `<div>` blocks.
- NO uncalibrated pure grays (`#000`, `#fff`, `#888`) — always use OKLCH tinted neutrals.
- NO bold-bombing (`font-weight: 800` everywhere) or unstyled default Inter monoculture.

## 2. Design Engineering Rules
- **Color**: Perceptually uniform OKLCH tinted neutrals + 1 restrained editorial brand accent + 1 semantic verification hue.
- **Depth**: Separate regions with spacing first, subtle tonal shift second, hairline dividers third, and multi-layered semi-transparent shadows only for truly elevated interactive surfaces (Composer, Modals, Popovers).
- **Concentric Radius**: Always satisfy `Outer Radius = Inner Radius + Padding`.
- **Typography**: Intentional Editorial Serif display headings + crisp Humanist Sans UI + `tabular-nums` Mono for telemetry/dates/citations.
- **Motion**: Use `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, durations `120ms–220ms`, tactile `:active { transform: scale(0.97); }`, and popovers entering from `scale(0.96)` (never `scale(0)`).
