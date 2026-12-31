# Signs the packaged Inter files leave out

`@fontsource/inter` has no `≥`, `≤`, `⁰` to `⁹` (except `¹ ² ³`), `₀` to `₉` or arrows. A report
must print them as the lab wrote them, so these five small files have them, one for each weight.

- Source: `inter-ui` 4.1.1 on npm, `web/Inter-{Regular,Medium,SemiBold,Bold,Italic}.woff2`.
- Cut with `subset-font` 2, WOFF 1, because pdfkit can't cut WOFF 2 itself.
- Signs: `≥≤≠≈±×→←−‑✓∞√⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻₀₁₂₃₄₅₆₇₈₉₊₋µ°`
- Licence: SIL Open Font License 1.1, in `LICENSE.txt`.
