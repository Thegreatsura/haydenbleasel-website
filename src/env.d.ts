// Scope the Workers types to these bindings so the site's browser scripts
// keep the DOM types. Astro adds ASSETS to the bindings in wrangler.jsonc.
declare module "cloudflare:workers" {
  export const DurableObject: typeof import("@cloudflare/workers-types").CloudflareWorkersModule.DurableObject;
  export const env: {
    ASSETS: { fetch: (input: URL | string) => Promise<Response> };
    NEWSLETTER_CODES: import("@cloudflare/workers-types").DurableObjectNamespace<
      import("./worker").NewsletterCodes
    >;
    SUBSCRIBE_LIMITER: import("@cloudflare/workers-types").RateLimit;
  };
}

interface SubtleCrypto {
  timingSafeEqual: (left: ArrayBuffer, right: ArrayBuffer) => boolean;
}
