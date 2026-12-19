// Runs before every test file. Astro supplies these virtual modules during
// builds and development; tests get small stand-ins instead.
import { mock } from "bun:test";
import { timingSafeEqual } from "node:crypto";

import { posts } from "../fixtures/content";

export const environment = {
  INSTAGRAM_TOKEN: "test-instagram-token",
  RESEND_AUDIENCE_ID: "test-audience-id",
  RESEND_TOKEN: "test-token",
};

mock.module("astro:content", () => ({
  // Collections are plain config objects, so tests can reach the schema.
  defineCollection: <T>(collection: T) => collection,
  getCollection: () => Promise.resolve(posts),
}));

mock.module("astro:env/server", () => environment);

// The Worker's bindings. Tests swap `limit` to exercise the rate limiter.
export const bindings = {
  ASSETS: {
    fetch: mock((_input: URL | string) =>
      Promise.resolve(
        new Response("<h1>Page not found</h1>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        })
      )
    ),
  },
  NEWSLETTER_CODES: {
    getByName: mock((_name: string) => ({
      consume: mock((_proof: ArrayBuffer) => Promise.resolve(false)),
      issue: mock((_proof: ArrayBuffer) => Promise.resolve(true)),
      recordConsent: mock((_invitation: string) => Promise.resolve()),
    })),
  },
  SUBSCRIBE_LIMITER: { limit: mock(() => Promise.resolve({ success: true })) },
};

Object.defineProperty(crypto.subtle, "timingSafeEqual", {
  configurable: true,
  value: timingSafeEqual,
});

class FakeDurableObject {
  readonly ctx: unknown;

  constructor(ctx: unknown) {
    this.ctx = ctx;
  }
}

mock.module("cloudflare:workers", () => ({
  DurableObject: FakeDurableObject,
  env: bindings,
}));

mock.module("@astrojs/cloudflare/entrypoints/server", () => ({ default: {} }));

mock.module("astro:middleware", () => ({
  defineMiddleware: <T>(handler: T) => handler,
}));
