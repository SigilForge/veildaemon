# SigilForge Studio design system

Covers every page that loads `studio/studio.css`: `/studio/`, `/rights/`, `/registry/` and the Web Design brochure.
SigilForge is the real-world studio. VeilCorp is a corporation inside the fiction, so its sigils, seals and
Orbitron type stay on the in-world surfaces. `DESIGN_CONSTRAINTS.md` governs those.

Source of truth: the tokens in `studio/studio.css` and the brand board at
`studio/assets/brand/sigilforge-brand-board.webp`.

## Palette

Void `#0a0a0c` (page), obsidian `#121316` (panels), charcoal `#1e2024`, gunmetal `#343840` (hairlines),
steel `#a5a9b1` (labels, frames), bone `#e7e7e7` (text), amethyst `#7b3dff` (action fill).
Use `--amethyst-light` for amethyst text on black. Ember and cyan are for state only.

## Type

Cinzel 400-700 for headings, navigation, buttons and labels. Spectral for reading text.
No italic display lines. Nothing below 10px.

## Construction

- Corners are 2px. Circles only for dots and seals.
- Separate with 1px hairlines and full frames. No drop shadows, no one-sided accent bars, no page-wide light bands.
- No label above a heading. A context line goes under it, in Spectral. Section heads end on a diamond-and-rule divider.
- Buttons are square, uppercase and double-ruled; the primary one is amethyst.
- Artwork gets a steel frame with a 5px mat.

## Changing it

Edit the tokens first. Bump `studio.css?v=` in every page, and `styleVersion` in
`scripts/render-static-rights-pages.mjs`, then run `npm run rights:render`.
