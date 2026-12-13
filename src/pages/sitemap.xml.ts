import type { APIRoute } from "astro";

import { pages } from "@/lib/pages";
import { aboutPortrait } from "@/lib/person";
import { getPosts, postPath } from "@/lib/posts";
import { url } from "@/lib/url";

export const prerender = true;

// A post's <lastmod> is its last editorial revision, or else the day it was
// published. The other pages have no date of their own, and the build time
// would claim a change on every deploy, so they go without.
export const GET: APIRoute = async () => {
  const posts = await getPosts();
  const entries = [
    ...pages.map((page) => ({
      path: page.path,
      updated: undefined as Date | undefined,
    })),
    ...posts.map((post) => ({
      path: postPath(post.id),
      updated: post.data.updated ?? post.data.date,
    })),
  ]
    .map((page) => {
      const lastmod = page.updated
        ? `\n    <lastmod>${page.updated.toISOString().slice(0, 10)}</lastmod>`
        : "";
      const image =
        page.path === "/about"
          ? `
    <image:image>
      <image:loc>${url}${aboutPortrait.path}</image:loc>
    </image:image>`
          : "";
      return `  <url>
    <loc>${url}${page.path === "/" ? "" : page.path}</loc>${lastmod}${image}
  </url>`;
    })
    .join("\n");

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${entries}
</urlset>`;

  return new Response(body, {
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
};
