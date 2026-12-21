# Homepage content: announcement ticker, hero slider, student video testimonials

## Where things live

| Part | Source | Managed by |
|---|---|---|
| Announcement ticker (below the navigation) | `homepage-content.json` (records with `kind: "announcement"`) | Admin → **Homepage Content** → Announcement ticker |
| Hero slider (BITSAT, JEE Main, VITEEE, Test Series) | `frontend/components/home/hero-slides.ts` (static promotional copy) | Code change |
| Student video testimonials (before Latest Blogs) | `homepage-content.json` (records with `kind: "video"`) | Admin → **Homepage Content** → Video testimonials |

`homepage-content.json` is an optional store in `DATA_STORE_DIR/data/`. If it is missing, the ticker shows the
six built-in default announcements and the testimonial section is hidden. Nothing else changes. There is no
database migration.

## Rules

- **Ticker.** Active announcements are shown in the saved order.
  - While no announcement has been saved, the built-in defaults are shown. **Copy defaults into the list**
    turns them into editable records.
  - If every saved announcement is inactive, the ticker is hidden.
- **Links.** A link must be a site path (`/test-series?exam=bitsat`) or an `https://` address.
- **Testimonials.** A testimonial is public only when it is **Approved** and **Active**. Pending, rejected and
  inactive testimonials are never sent to the browser.
  - **Verified student:** set this only after confirming the student's enrolment.
  - **Real content only:** use real students' videos, names and words, with their consent. Never add placeholder or invented testimonials.
- **Supported videos.** Vimeo (including unlisted links with a hash), YouTube (watch, youtu.be, shorts and
  embed links), and `.mp4` or `.webm` files given as an `https://` address or a site path.
  - **Thumbnails:** YouTube supplies one automatically. For Vimeo or a file, set a thumbnail URL, otherwise a
    plain branded panel is shown.
- **Permissions.** Access uses the **SEO** module.
  - The Content Manager can view, create and update.
  - Deleting needs the delete permission (Super Admin). Use **Inactive** to remove an item from the homepage instead.
  - Every change is written to the admin activity log.

## Hero visuals

- **Built-in illustrations.** The project has no approved campus photography or exam creatives. Each slide
  therefore shows a code-drawn illustration of the 10Q computer-based test interface. It contains no stock
  photos and makes no score claims; the Test Series slide is labelled "Sample report".
- **Using an approved creative.** Add `image: { src, alt, width, height }` to the slide in `hero-slides.ts`.
  The first slide's image is preloaded and the others are lazy-loaded.

## Test series exam filter

`/test-series?exam=bitsat | jee-main | viteee` filters the public catalogue. The canonical URL stays `/test-series`,
and any other value shows the full catalogue.

## Tests

- `node scripts/test-homepage-content-offline.js`: the content module, run against a temporary store.
- `ISOLATED_ENV_ROOT=… ISOLATED_PORT=… node scripts/test-homepage-content-http.js`: access control, CSRF,
  public visibility, section order and CTA routes. Run it against an isolated server only.
