# Homepage content: announcement ticker, hero course carousel, student video testimonials

## Where things live

| Part | Source | Managed by |
|---|---|---|
| Announcement ticker (below the navigation) | `homepage-content.json` (records with `kind: "announcement"`) | Admin → **Homepage Content** → Announcement ticker |
| Hero, left side (headline, description, Explore Courses / Explore Test Series) | `frontend/components/home/HomepageHero.tsx` (static copy) | Code change |
| Hero, right side (course card carousel) | Course records from Course Master; which courses and their order come from `homepage-content.json` (records with `kind: "heroCourse"`) | Admin → **Homepage Content** → Hero courses |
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

## Hero course carousel

- **Real course data only.** Each card shows an existing course record: its card thumbnail (else its banner),
  title, short description, exam and server-side price, plus **Explore Course**, which opens that course's own page.
  Hero entries only reference a course by id; they never copy or change course records.
- **Which courses appear.**
  - **Featured:** active hero entries whose course is public (published, active and visible to visitors),
    in the saved order.
  - **Automatic fallback:** while nothing is featured (or every featured entry is inactive or no longer public),
    the hero shows the first 6 courses of the homepage "Top Courses" list (Show on Home, else all public courses).
    Feature courses explicitly to control what visitors see first.
  - A course that is unpublished, deactivated or archived disappears from the hero automatically.
- **Overrides.** An optional headline (90 characters) and short description (200 characters) replace the
  course's title and description on the card only.
- **Images.** An image that cannot be served shows a branded 10Q panel instead. Nothing is invented.
- **Behaviour.** Rotates every 5.5 s; previous / next, dots, Left / Right arrow keys and touch swipe. Pauses on
  hover, keyboard focus, hidden tab or the pause button. With reduced motion there is no automatic rotation.
  All cards share one height, so changing course never shifts the layout.

## Test series exam filter

`/test-series?exam=bitsat | jee-main | viteee` filters the public catalogue. The canonical URL stays `/test-series`,
and any other value shows the full catalogue.

## Tests

- `node scripts/test-homepage-content-offline.js`: the content module, run against a temporary store.
- `node scripts/test-hero-courses-offline.js`: hero course selection, order, overrides and fallback, run against a
  temporary copy of the course data.
- `ISOLATED_ENV_ROOT=… ISOLATED_PORT=… node scripts/test-homepage-content-http.js`: access control, CSRF,
  public visibility, section order and CTA routes. Run it against an isolated server only.
