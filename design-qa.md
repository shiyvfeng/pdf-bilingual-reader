# Floating Ball Design QA

## Comparison target

- Source visual truth:
  - `/var/folders/r0/khmw4rj92h97vtbc3g329vjh0000gn/T/codex-clipboard-16e627a4-c917-4d04-b8c6-7e3c5fa887c2.png` (previous hover state)
  - `/var/folders/r0/khmw4rj92h97vtbc3g329vjh0000gn/T/codex-clipboard-219038c3-11aa-45bd-bcbb-83147dacbfe3.png` (previous idle state)
  - User brief: idle reveals just over half of the circle and roughly half of the icon; the icon remains centred in the circle and keeps the same size while the whole control moves. Hover retains a solid backing to the right edge so its corners do not create enter/leave jitter.
- Implementation screenshots:
  - `/private/tmp/pdf-ball-visual-qa/implementation-idle-full.png`
  - `/private/tmp/pdf-ball-visual-qa/implementation-hover-backed-full.png`
  - `/private/tmp/pdf-ball-visual-qa/before-after-comparison.png`
- Viewport: `1280 × 720` CSS pixels.
- States: idle and `mouseenter` hover; keyboard/click focus expansion was also exercised.

## Full-view comparison evidence

- Idle renders a fixed `44 × 44px` circle translated `21px` beyond the right edge, leaving `23px` visible.
- The fixed `26 × 26px` icon remains geometrically centred: its centre delta from the circle is `(0, 0)` in both states.
- Hover keeps the control at `44 × 44px`, uses `22px 0 0 22px` radii, and restores the flat right-side backing without widening the control.
- The same `26 × 26px` icon remains centred at delta `(0, 0)`; the previous width and icon-size morphing remain removed.
- Both hover corner probes (`top-right` and `bottom-right`) resolve to the floating-ball element, confirming the backing is a continuous hit target at the page edge.
- Browser console check: no errors.

## Focused region comparison evidence

- Combined comparison: `/private/tmp/pdf-ball-visual-qa/before-after-comparison.png`.
- The implementation captures were normalized to `2×` for comparison with the supplied Retina-scale screenshots.
- Idle now exposes slightly more than half a circle and approximately half the centred icon.
- Hover keeps the original edge backing for stable hit-testing, but no longer widens from `44px` to `50px`; the circle and fixed-size icon therefore move as one object.

## Required fidelity surfaces

- Fonts and typography: not applicable; the control has no visible text.
- Spacing and layout rhythm: passed. Control width is stable at `44px`; idle reveal is `23/44px`; icon-to-circle centre delta is zero; hover backing reaches both right corners.
- Colors and visual tokens: passed. Existing warm-white background, border, shadow, and `0.58`/`0.96` opacity tokens are preserved.
- Image quality and asset fidelity: passed. The real `icons/icon48.png` brand asset is used at a stable `26 × 26px`; no substitute artwork was introduced.
- Copy and content: passed. Existing accessible title and label are unchanged.

## Findings

- No remaining P0/P1/P2 visual mismatch against the requested behavior.

## Comparison history

1. Initial implementation pass fixed the variable-width pill and variable icon size, but the first idle capture showed `transform: none`, so the full circle remained visible. This was a P1 mismatch.
2. Added the initial `translateX(21px)` state and repeated the capture. Post-fix evidence measured `23px` of the circle and `14px` of the `26px` icon visible.
3. Repeated hover capture through the actual `mouseenter` handler. Post-fix evidence measured a full `44 × 44px` circle, unchanged `26 × 26px` icon, and centre delta `(0, 0)`.
4. User review identified that rounding the hover state on all four corners had removed the required edge backing and could reintroduce corner jitter. Restored the flat right-side backing without restoring width/icon-size morphing; post-fix probes confirm both right corners remain inside the hit target and the icon centre delta remains `(0, 0)`.

## Primary interactions tested

- Idle docking.
- Mouse-enter expansion handler.
- Top-right and bottom-right hover-corner hit targets.
- Keyboard/click focus expansion.
- No browser console errors.

## Implementation checklist

- [x] Replace width morphing with translation of one fixed circle.
- [x] Reveal just over half the circle at rest.
- [x] Keep icon dimensions constant across idle and interactive states.
- [x] Keep icon centred in the circle in every state.
- [x] Preserve the flush right-edge hit area and existing opacity behavior.
- [x] Pass automated tests, syntax check, and visual QA.

## Follow-up polish

- None required for this request.

final result: passed
