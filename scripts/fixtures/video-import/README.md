# Video Master PDF import fixtures (synthetic)

Synthetic test PDFs for `scripts/test-video-import-feature10.js`. They contain no real data; the
Vimeo ids are made-up numbers (the sample `https://vimeo.com/1222056240?fl=ip&fe=ec` is the owner's
controlled test link). Regenerate: `python generate-fixture-html.py`, then print each `.html` with a
Chromium browser (`msedge --headless=new --no-pdf-header-footer --print-to-pdf=<name>.pdf <name>.html`).

| file | content |
|---|---|
| one-row.pdf | header table, 1 row, URL with query parameters |
| ten-rows.pdf | Course / Subject / Chapter lines + 10-row table (wrapped "S. No." header, mixed URL forms) |
| mixed.pdf | duplicate id, unknown topic, YouTube link, Vimeo link without id, wrapped long title |
| lines.pdf | no table: "1. Topic – Title – URL" lines |
| multi-page.pdf | 40 rows over 2 pages with the header repeated |
| scanned.pdf | image-only page (no text layer: OCR required) |
