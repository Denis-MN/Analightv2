# Signs the packaged Inter files leave out

`@fontsource/inter` has no `≥`, `≤`, `⁰` to `⁹` (except `¹ ² ³`), `₀` to `₉` or arrows. A report
must print them as the lab wrote them, so these five small files have them, one for each weight.

- Source: `inter-ui` 4.1.1 on npm, `web/Inter-{Regular,Medium,SemiBold,Bold,Italic}.woff2`.
- Cut with `subset-font` 2, WOFF 1, because pdfkit can't cut WOFF 2 itself.
- Signs: `≥≤≠≈±×→←−‑✓∞√⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻₀₁₂₃₄₅₆₇₈₉₊₋µ°`
- Licence: SIL Open Font License 1.1, in `LICENSE.txt`.

The exact cut, in a folder with `subset-font` 2 and the files above:

```js
const signs = '≥≤≠≈±×→←−‑✓∞√⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻₀₁₂₃₄₅₆₇₈₉₊₋µ°';
await subset(readFileSync('Inter-Regular.woff2'), signs, { targetFormat: 'woff' });
```

SHA-256:

```
5a505095597f4aa294577670503a68b626781afb63bd6819a4088239f2d7eb49  inter-signs-400-italic.woff
fd0643c37bd79d2cbb683e041c364d2e17a7b5f70598c4ca7b9d716b2d573f39  inter-signs-400-normal.woff
7cdbdd1a27d1295f4579c25aa15f278b4231dc47fa02207b0b556992b155b7f6  inter-signs-500-normal.woff
1c046355f8796bfaf4698404092cc703e0274b491d9873420ced164c74d4dd9f  inter-signs-600-normal.woff
b8932ac5950474b70bb9144db1bdf3ad8724a02dd2f72b0e462e88bb86c9e525  inter-signs-700-normal.woff
```
