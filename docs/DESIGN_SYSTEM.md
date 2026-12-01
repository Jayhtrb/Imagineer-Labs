# Design system

Imagineer Labs uses a **dark-first** interface built on three brand families:

| Family               | Role                                   | Key value             |
| -------------------- | -------------------------------------- | --------------------- |
| **Imagineer Orange** | Primary actions, focus, active state   | `#FF6B1A`             |
| **Imagineer Purple** | Accent, secondary emphasis, "new/soon" | `#8B4DFF`             |
| **Graphite**         | Surfaces, borders and text             | `#0B0C0F` → `#F5F6F8` |

> The hex values above are the implementation defaults. If the approved brand guide specifies
> different values, update the `@theme` block in `apps/web/src/app/globals.css` (and the logo
> SVGs) — every component reads from these tokens, so no other code changes are needed.

All tokens are defined once, as Tailwind CSS v4 `@theme` variables in
[`apps/web/src/app/globals.css`](../apps/web/src/app/globals.css), and are available as utilities
(`bg-surface`, `text-muted`, `border-border`, `bg-orange-500`, …).

## Semantic tokens — use these first

| Token                                 | Use                                   |
| ------------------------------------- | ------------------------------------- |
| `background`                          | App canvas (graphite-950)             |
| `surface`                             | Cards, sidebar (graphite-900)         |
| `surface-raised`                      | Inputs, hover states (graphite-850)   |
| `surface-overlay`                     | Active nav item, menus (graphite-800) |
| `border` / `border-strong`            | Dividers / interactive outlines       |
| `foreground`                          | Primary text                          |
| `muted` / `subtle`                    | Secondary / tertiary text             |
| `primary` (+ `-hover`, `-foreground`) | Main call to action (orange)          |
| `accent` (+ `-hover`, `-foreground`)  | Secondary emphasis (purple)           |
| `ring`                                | Focus outlines                        |
| `success` `warning` `danger` `info`   | Status colours                        |

Prefer semantic tokens over raw scale values so a future theme change is a token change.

## Brand utilities

- `bg-brand-gradient` — orange → purple, 135°. Use sparingly: logo, avatar, active indicator, hero accents.
- `text-brand-gradient` — gradient text for a single emphasised phrase.
- `bg-app-glow` — subtle orange/purple radial glow for page backgrounds.
- `shadow-card`, `shadow-glow-orange`, `shadow-glow-purple`.

## Components (`apps/web/src/components/ui`)

| Component          | Variants                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `Button`           | `primary`, `accent`, `secondary`, `ghost`, `danger`; sizes `sm`, `md`, `lg`, `icon`. `buttonClassName()` styles links as buttons. |
| `Card`             | `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`                                                               |
| `Badge`            | tones `neutral`, `orange`, `purple`, `success`, `warning`                                                                         |
| `Input`, `Label`   | Dark field with orange focus ring                                                                                                 |
| `Logo`, `LogoMark` | Gradient mark + wordmark                                                                                                          |

Shell components (`components/shell`): `AppShell`, `Sidebar`, `MobileNav`, `Topbar`,
`PageHeader`, `EmptyState`.

## Layout

- Sidebar width `w-sidebar` (16rem), fixed from `lg` (1024px) up; below that it becomes a
  slide-in drawer opened from the top bar.
- Top bar height `h-topbar` (3.75rem), sticky with backdrop blur.
- Content max width `max-w-7xl`, gutters `px-4 sm:px-6 lg:px-8`.

## Typography & shape

- System sans stack (Inter if installed). Headings `font-semibold tracking-tight`.
- Radius: `sm` 6px · `md` 10px (controls) · `lg` 14px (cards) · `xl` 20px (auth panel).

## Accessibility rules

- Visible focus on every interactive element (global `:focus-visible` uses `ring`).
- Icons are `aria-hidden`; icon-only buttons carry an `aria-label`.
- Active navigation uses `aria-current="page"`; disabled items use `aria-disabled`.
- "Skip to content" link in the shell; motion is reduced under `prefers-reduced-motion`.
- Body text on graphite surfaces meets WCAG AA (`foreground` and `muted` on `surface`).
