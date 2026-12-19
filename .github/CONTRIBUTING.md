# Contributing to haydenbleasel.com

This repo is the source for [haydenbleasel.com](https://haydenbleasel.com). It's an [Astro](https://astro.build) site running on [Cloudflare Workers](https://workers.cloudflare.com). Pages are prerendered at build time. The Worker handles newsletter signups, redirects and missing pages.

The root `README.md` is the GitHub profile README for [@haydenbleasel](https://github.com/haydenbleasel), so documentation for the site lives here instead.

## Prerequisites

- Node.js 22.23.4+, or 24.15+ on Node.js 24 (Astro's CLI runs on Node and exits below 22.23.4; Ultracite asks for 24.15 on the 24 line)
- Bun 1.4.4+

```bash
bun install
```

## Workflow

```bash
bun run dev            # dev server at http://localhost:3010
bun run build          # build the site into dist/
bun run preview        # serve the last build in the local Workers runtime
bun run deploy         # build and deploy to Cloudflare
bun run check          # Ultracite lint + format check
bun run fix            # auto-fix lint + format
bun run types          # astro check
bun run test           # bun test
bun run test:coverage  # bun test --coverage
```

Use `bun run build` rather than `bun build`, which runs Bun's bundler instead of the script.

Coverage is gated at 100% of lines and functions in every TypeScript file under `src/`, and only under `test:coverage` — a plain `bun test` run won't fail on it. `__tests__/modules.test.ts` loads every module, so a new one without tests fails the gate instead of going unreported. Bun can't load `.astro` files, so they're outside what's measured.

A pre-commit hook runs `check`, `test:coverage` and `types`. CI (`.github/workflows/ci.yml`) runs the same on every pull request, plus a build.

## Environment variables

The newsletter signup needs Resend credentials. Locally, put them in `.dev.vars` or `.env` (both are gitignored). Without them, the signup endpoint returns a 503, or redirects a form posted without JavaScript back to the form with an error. Local requests with real credentials send real email. The test suite uses stand-ins.

| Variable | Purpose |
| --- | --- |
| `RESEND_TOKEN` | Resend API key with permission to send from `newsletter.haydenbleasel.com`, read and create contacts and add them to a segment |
| `RESEND_AUDIENCE_ID` | The Resend segment new subscribers join |
| `SITE_ORIGIN` | Optional. Overrides the canonical origin, which defaults to `https://haydenbleasel.com` in builds and `http://localhost:3010` in dev |
| `INSTAGRAM_TOKEN` | Optional. An access token for the Instagram account whose reels `/reels` shows |

`INSTAGRAM_TOKEN` is read while the site builds, so it goes in `.env` or the shell's environment; `.dev.vars` only reaches the Worker. Without it, `/reels` has no reels.

The token comes from a Meta app's dashboard: in the Instagram use case, open "API setup with Unified login" and generate an access token for the account. The account has to be a professional one, hold the app's Instagram Tester role, and belong to the business portfolio that the login shares with the app. Meta shows the token once. It's a system-user token for `graph.facebook.com`; `graph.instagram.com` doesn't accept it.

## Writing posts

Add a Markdown file to `src/content/posts/` with a lowercase, hyphenated filename and this frontmatter:

```yaml
---
title: Your post title
description: A short description for page metadata and the RSS feed.
date: 2026-10-07
---
```

The filename becomes the URL: `streamdown.md` is `/writing/streamdown`. Every post marks Writing as the current section in the nav. If you rename a post, add a redirect from its old URL in `src/lib/redirects.ts`.

The title comes from the frontmatter, so start the body with prose and use `##` for section headings. Images go in `public/images/writing/<post>/`. Use WebP for screenshots. The build reads each image's size to set `width` and `height`, and fails if the file is missing (`src/lib/markdown-images.ts`).

Posts are listed newest first on `/writing`, the latest three appear on the homepage, and every post is added to the RSS feed and sitemap automatically. Each post also gets a social card built with Takumi from its title, description and date. It's served at `/og/<post-path>.png` (so `/og/writing/streamdown.png`) and linked in the page's Open Graph, Twitter and article metadata.

For a substantive editorial revision, add `updated: YYYY-MM-DD`. This sets the article's modified-time metadata and moves the sitemap's `lastmod`, which is otherwise the publication date, but the post itself only shows the original date. Keep `date` as the original publication date, and never derive `updated` from the build time.

## Other content

Most of the rest of the site comes from typed data in `src/lib/`:

| File | What it drives |
| --- | --- |
| `projects.ts` | Projects on the homepage and the About page |
| `appearances.ts` | Talks, panels and judging on `/speaking`. Entries with an `event` are featured as upcoming until they end |
| `press.ts` | `/press` |
| `writing.ts` | Articles and courses published elsewhere, on `/writing` and in the RSS feed. Give each new entry the publication `date` shown on the article: the feed dates an entry without one to January 1 of its `year` |
| `pages.ts` | Titles and descriptions for each page's metadata and social card |
| `person.ts` | The bio and schema.org `Person` data used in page metadata, including my profiles on other sites (`sameAs`), and the `WebSite` node the homepage declares, which is where Google reads the site's name |
| `redirects.ts` | Redirects for old URLs, applied in `src/middleware.ts`. Middleware only runs for paths that match a route, so `src/pages/[...path].ts` catches the rest and serves the 404 page when nothing redirects |

The work history on the About page is written directly in `src/pages/about.astro`, and the social icons in the footer in `src/components/social-links.astro`.

## Rights and notices

Only submit work you have permission to publish in this public repository and on the site. Include the source and applicable license or permission for third-party material. Check that permission covers the files themselves, any edits or crops, social cards and feeds. Keep private agreements and personal information out of the repo.

The repo has no general reuse license. Third-party terms apply to their respective materials. The layout embeds [the icon notices](../public/icon-notices.txt) in each page. Keep [software notices](../public/third-party-notices.txt) current with the packages shipped in browser assets and Worker bundles. Recheck the generated files and source maps when changing dependencies.

## Reels

`/reels` shows the reels from my Instagram account. The build asks the Instagram API for them (`src/lib/reels.ts`) and links each one to the reel on Instagram; the videos themselves stay there. Instagram's image URLs are signed and expire, so the build also saves each reel's cover at `/reels/<id>.jpg` (`src/pages/reels/[id].jpg.ts`). Instagram's covers are around 400 KB each, so the build resizes them with [sharp](https://sharp.pixelplumbing.com) to 420 pixels wide, twice the widest the grid shows them.

Many covers have rounded corners already cut into them on black. The frames on the page are rounded slightly more than that, as a percentage of their width, so the black never shows; a fixed radius would let it through at some sizes.

The page's HTML lists every reel, so they're all there without JavaScript. With it, `src/lib/paged-reels.ts` holds back all but the newest 30 and shows 30 more whenever the end of the grid comes within a screen's height of the window. The "Load more" button under the grid does the same, in case scrolling doesn't; it shares `.more-button` in `src/styles/globals.css` with "Show more" on the About page. To keep a reel off the page altogether, add its ID to `HIDDEN_REELS` in `src/lib/reels.ts`.

The page is prerendered, so a new reel appears the next time the site deploys. When a token is set and Instagram rejects the request, the build fails instead of publishing an empty page.

For a removal, add the ID to `HIDDEN_REELS` even if the reel is still available on Instagram. That filter applies to both the page and the cover route. After deploying, check that the permalink is absent from `/reels` and that `/reels/<id>.jpg` returns 404. If Cloudflare still serves an old copy, purge the affected URLs and check again. New covers revalidate on reuse. Older browser caches may retain a copy for up to 30 days.

## Conventions

- Code style is enforced by [Ultracite](https://github.com/haydenbleasel/ultracite) (Oxlint and Oxfmt) with its `core` and `astro` presets.
- Pages build as flat HTML files (`build.format: "file"`) and URLs have no trailing slash. `public/_redirects` canonicalizes `.html` and trailing-slash URLs before requests reach the Worker.
- The site and social cards share the Latin variable WOFF2 from `@fontsource-variable/inter`. Vite fingerprints the browser file, and the layout preloads it. When upgrading Inter, keep `public/fonts/inter-license.txt` in sync with the package license.
- Astro's Cloudflare adapter adds immutable caching for fingerprinted assets under `/_astro/`. `public/_headers` sets the security headers for static assets. HSTS and `X-Content-Type-Options` are set on the Cloudflare zone, so they also cover responses the Worker generates.
- `public/_headers` also sets the Content-Security-Policy. A new third-party script, image host or request target has to be added to it, or browsers block it.
- Every post is also built as Markdown at `<post URL>.md` and indexed in `/llms.txt`, for agents and answer engines. Both are generated from the posts collection.
- Structured data for projects comes from `projectSchema` in `src/lib/projects.ts`. `vercelProjects` in that file mirrors the "Created" list under Vercel on the About page, so change them together.
- Each post's structured data includes a `BreadcrumbList` (`postBreadcrumbs` in `src/lib/posts.ts`): the homepage, Writing, then the post.
- The favicons are cut from `public/photo-1x1.jpg`, with corners rounded by 3/32 of the width. Pages link to `public/icon.png`, which is 96 pixels because Google asks for more than 48 for the icon beside search results. `public/favicon.ico` holds 16, 32 and 48 pixel copies for clients that request that path without reading the page.
- `/api/subscribe` checks the `SUBSCRIBE_LIMITER` binding in `wrangler.jsonc` before reading a form. It allows 5 requests a minute per visitor address, caps each body at 8 KiB and ignores submissions that fill the hidden `website` field.
- Put client-side behavior in a `src/lib/` module that the component's `<script>` imports, like `nav-hover.ts` or `paged-reels.ts`, so it's covered by tests. Logic inside an `.astro` file isn't.
- CSS is inlined into every page (`build.inlineStylesheets: "always"`) rather than loaded as a separate stylesheet. With an external stylesheet, desktop Chrome occasionally painted pages unstyled on internal navigation before snapping into place, a layout shift of about 0.55 (1.0 on About). Keep it inline unless the CSS grows several times larger than its current ~6 KB gzipped.
- Tests live in `__tests__/` and run on `bun:test`. `__tests__/support/preload.ts` stands in for Astro's virtual modules (`astro:content`, `astro:env/server` and `astro:middleware`), and browser scripts are tested against [happy-dom](https://github.com/capricorn86/happy-dom) with the helpers in `__tests__/support/dom.ts`.

## Deployment

The site deploys to Cloudflare Workers as `haydenbleasel-web` and is served on haydenbleasel.com as a Workers Custom Domain (see `wrangler.jsonc`). Pushing to `main` runs the deploy workflow (`.github/workflows/deploy.yml`), which runs the checks, types and tests, then deploys.

The deploy workflow also runs every hour and deploys when an event in `appearances.ts` started or ended in the past two hours. `/speaking` is prerendered, so this is what drops an ended event, or marks one as happening now, for visitors without JavaScript. The page's script does the same in the browser.

Manual deployments also require the `main` branch. The deploy job skips other branches and tags.

### Newsletter confirmation

`src/worker.ts` exports Astro's request handler and the `NewsletterCodes` Durable Object. Wrangler provisions the SQLite-backed `NEWSLETTER_CODES` binding declared in `wrangler.jsonc` on deployment. It needs no separate database setup.

The first POST to `/api/subscribe` sends an 8-digit code from `hayden@newsletter.haydenbleasel.com`. A second POST with the address and code confirms the signup. Only that step can add a Resend contact. The native form uses the same endpoint and shows the code input after the redirect.

Each address and segment pair gets its own object, named by a digest. It stores a digest of the latest code, an expiry, an attempt count and send times. Codes expire after 15 minutes, a successful confirmation or five incorrect guesses. Resends replace the previous code and are limited to one per minute and three per rolling hour. An alarm clears the verification data an hour after the last send.

After confirmation, the Worker checks the global preference in Resend. It creates a missing contact, adds an active contact to the segment or leaves an unsubscribed contact alone. An ambiguous lookup stops the signup. A consumed code cannot be reused. Never log the outbound lookup URL, email, code or provider response body.

The object keeps only the latest successful signup time, page and invitation text for 365 days. Keep the form, the receipt and `src/pages/privacy.astro` in sync. The tests in `__tests__/worker.test.ts` simulate a repeat signup after an unsubscribe without sending email or touching live contacts. For any live check, use an isolated test list and a dedicated address you control.

### Deployment credentials

CI passes the Instagram token only to `bun run build`. A separate `bun run wrangler deploy` step receives the Cloudflare credentials and ships the existing build using the generated `.wrangler/deploy/config.json`.

The deploy workflow needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets, and `INSTAGRAM_TOKEN` to list reels on `/reels`. Meta's dashboard lists that token as never expiring, but if it's revoked, deploys fail until the secret is replaced. The Resend credentials are set on the Worker itself:

```bash
bunx wrangler secret put RESEND_TOKEN
bunx wrangler secret put RESEND_AUDIENCE_ID
```
