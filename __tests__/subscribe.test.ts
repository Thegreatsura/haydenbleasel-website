import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";

import {
  HONEYPOT_FIELD,
  newsletterInvitation,
  outcomes,
  subscribe,
} from "../src/lib/subscribe";
import { bindings } from "./support/preload";

// Failures are logged for the Worker's logs; keep them out of the test output.
let logged: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  logged.mockRestore();
});

const environment = {
  audienceId: "test-audience-id",
  token: "test-token",
  codes: bindings.NEWSLETTER_CODES,
};
const buildRequest = (
  email?: string,
  headers: HeadersInit = {},
  code?: string
) => {
  const formData = new FormData();
  if (email !== undefined) {
    formData.set("email", email);
  }
  if (code !== undefined) {
    formData.set("code", code);
  }
  return new Request("http://localhost/api/subscribe", {
    body: formData,
    headers,
    method: "POST",
  });
};
// What a browser sends when it submits the form itself, without the script.
const NAVIGATION = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: "http://localhost/?ref=x#newsletter-invalid",
  "Sec-Fetch-Mode": "navigate",
};

const confirmSignup = async (lookup: Response, write = new Response()) => {
  const recordConsent = mock((_invitation: string) => Promise.resolve());
  const send = mock((_url: string, init: RequestInit) =>
    Promise.resolve(init.method === "POST" ? write : lookup)
  );
  const response = await subscribe(
    buildRequest(" Test+news@example.com ", {}, "12345678"),
    {
      ...environment,
      codes: {
        getByName: () => ({
          ...environment.codes.getByName("test"),
          consume: () => Promise.resolve(true),
          recordConsent,
        }),
      },
    },
    send as unknown as typeof fetch
  );
  return { recordConsent, response, send };
};

describe("subscribe", () => {
  test("rejects rate-limited and declared oversized forms without reading them", async () => {
    const limit = mock(() => Promise.resolve({ success: false }));
    const blocked = buildRequest("test@example.com");
    const oversized = buildRequest("test@example.com", {
      "Content-Length": "8193",
    });
    const send = mock(() => Promise.resolve(new Response()));
    const limited = await subscribe(
      blocked,
      { ...environment, limiter: { limit } },
      send as unknown as typeof fetch
    );
    expect(limited.status).toBe(429);
    expect(blocked.bodyUsed).toBe(false);
    const rejected = await subscribe(
      oversized,
      environment,
      send as unknown as typeof fetch
    );
    expect(rejected.status).toBe(413);
    expect(oversized.bodyUsed).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test.each([undefined, "20"])(
    "stops an oversized stream with length %s",
    async (length) => {
      const send = mock(() => Promise.resolve(new Response()));
      const cancel = mock(() => {});
      const stream = new ReadableStream({
        cancel,
        start(controller) {
          controller.enqueue(new Uint8Array(8192));
          controller.enqueue(new Uint8Array(1));
        },
      });
      const headers = new Headers({
        "Content-Type": "application/x-www-form-urlencoded",
      });
      if (length) {
        headers.set("Content-Length", length);
      }
      const request = new Request("https://example.com/api/subscribe", {
        body: stream,
        headers,
        method: "POST",
      });
      const response = await subscribe(
        request,
        environment,
        send as unknown as typeof fetch
      );
      expect(response.status).toBe(413);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    }
  );

  test("accepts a native form at the exact byte limit and rejects an empty post", async () => {
    const send = mock(() => Promise.resolve(new Response()));
    const body = "email=reader%40example.com&extra=".padEnd(8192, "a");
    const request = new Request("https://example.com/api/subscribe", {
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      method: "POST",
    });
    const accepted = await subscribe(
      request,
      environment,
      send as unknown as typeof fetch
    );
    expect(accepted.status).toBe(202);
    const empty = new Request(request.url, { method: "POST" });
    const rejected = await subscribe(
      empty,
      environment,
      send as unknown as typeof fetch
    );
    expect(rejected.status).toBe(400);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("rejects missing and malformed email before contacting Resend", async () => {
    const send = mock(() => Promise.resolve(Response.json({ id: "123" })));
    await Promise.all(
      [
        undefined,
        "invalid",
        "a".repeat(255),
        "name<other@example.com>",
        "one,two@example.com",
      ].map(async (email) => {
        const response = await subscribe(
          buildRequest(email),
          environment,
          send as unknown as typeof fetch
        );
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          error: "Invalid email address",
          message: "",
        });
      })
    );
    expect(send).not.toHaveBeenCalled();
  });

  test("rejects a body that isn't form data", async () => {
    const send = mock(() => Promise.resolve(Response.json({ id: "123" })));
    const response = await subscribe(
      new Request("http://localhost/api/subscribe", {
        body: "email=test@example.com",
        headers: { "Content-Type": "text/plain" },
        method: "POST",
      }),
      environment,
      send as unknown as typeof fetch
    );
    expect(response.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  test("tells a bot that filled the hidden field it worked, and adds nobody", async () => {
    const send = mock(() => Promise.resolve(Response.json({ id: "123" })));
    const formData = new FormData();
    formData.set("email", "bot@example.com");
    formData.set(HONEYPOT_FIELD, "https://spam.example");
    const response = await subscribe(
      new Request("http://localhost/api/subscribe", {
        body: formData,
        method: "POST",
      }),
      environment,
      send as unknown as typeof fetch
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      error: "",
      message: outcomes.confirm.message,
    });
    expect(send).not.toHaveBeenCalled();
  });

  test("limits signups per visitor address before contacting Resend", async () => {
    const send = mock(() => Promise.resolve(Response.json({ id: "123" })));
    const limit = mock(({ key }: { key: string }) =>
      Promise.resolve({ success: key !== "203.0.113.7" })
    );
    const attempt = (headers: HeadersInit) =>
      subscribe(
        buildRequest("test@example.com", headers),
        { ...environment, limiter: { limit } },
        send as unknown as typeof fetch
      );

    const limited = await attempt({ "CF-Connecting-IP": "203.0.113.7" });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({
      error: "Too many attempts. Please try again in a minute.",
      message: "",
    });
    expect(send).not.toHaveBeenCalled();

    const allowed = await attempt({ "CF-Connecting-IP": "203.0.113.8" });
    expect(allowed.status).toBe(202);
    // Requests without the header (local development) share one bucket.
    await attempt({});
    expect(limit.mock.calls.map(([options]) => options.key)).toEqual([
      "203.0.113.7",
      "203.0.113.8",
      "unknown",
    ]);
  });

  test("creates only a missing contact and records the signup wording", async () => {
    const { recordConsent, response, send } = await confirmSignup(
      Response.json({ name: "not_found" }, { status: 404 })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      error: "",
      message: "Subscribed!",
    });
    expect(send.mock.calls[0][0]).toBe(
      "https://api.resend.com/contacts/test%2Bnews%40example.com"
    );
    expect(send).toHaveBeenCalledWith(
      "https://api.resend.com/contacts",
      expect.objectContaining({
        body: JSON.stringify({
          email: "test+news@example.com",
          segments: [{ id: environment.audienceId }],
        }),
        headers: {
          Authorization: "Bearer test-token",
          "Content-Type": "application/json",
        },
        method: "POST",
      })
    );
    expect(recordConsent).toHaveBeenCalledWith(newsletterInvitation);
  });

  test("a verified address with a global opt-out stays unsubscribed", async () => {
    const { recordConsent, response, send } = await confirmSignup(
      Response.json({ id: "previous", unsubscribed: true })
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: outcomes.unsubscribed.error,
      message: "",
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].body).toBeUndefined();
    expect(recordConsent).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
  });

  test("only adds an active contact to the segment", async () => {
    const { recordConsent, response, send } = await confirmSignup(
      Response.json({ id: "active", unsubscribed: false })
    );
    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
    const [, [url, init]] = send.mock.calls;
    expect(url).toBe(
      "https://api.resend.com/contacts/active/segments/test-audience-id"
    );
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(recordConsent).toHaveBeenCalledWith(newsletterInvitation);
  });

  test("never guesses a subscription preference after an unclear lookup", async () => {
    const lookups = [
      Response.json({ message: "reader@example.com" }, { status: 429 }),
      Response.json({ name: "other" }, { status: 404 }),
      Response.json({ id: "missing-preference" }),
      Response.json({ unsubscribed: false }),
      new Response("invalid JSON"),
    ];
    const results = await Promise.all(
      lookups.map((lookup) => confirmSignup(lookup))
    );
    for (const { recordConsent, response, send } of results) {
      expect(response.status).toBe(502);
      expect(send).toHaveBeenCalledTimes(1);
      expect(recordConsent).not.toHaveBeenCalled();
    }
    expect(logged.mock.calls).toEqual([
      ["Newsletter signup failed: request errored"],
    ]);
  });

  test("doesn't record a failed signup", async () => {
    const { recordConsent, response } = await confirmSignup(
      Response.json({ id: "active", unsubscribed: false }),
      new Response(null, { status: 503 })
    );
    expect(response.status).toBe(502);
    expect(recordConsent).not.toHaveBeenCalled();
  });

  test("reports missing configuration without sending a request", async () => {
    const send = mock(() => Promise.resolve(Response.json({ id: "123" })));
    const response = await subscribe(
      buildRequest("test@example.com"),
      {},
      send as unknown as typeof fetch
    );
    expect(response.status).toBe(503);
    expect(send).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("missing Worker configuration")
    );
  });

  test("returns a retryable error when Resend rejects the request", async () => {
    const send = mock(() =>
      Promise.resolve(
        Response.json({ message: "Rejected test@example.com" }, { status: 429 })
      )
    );
    const response = await subscribe(
      buildRequest("test@example.com"),
      environment,
      send as unknown as typeof fetch
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "Signup failed. Please request a new code in a minute.",
      message: "",
    });
    expect(logged.mock.calls).toEqual([
      ["Newsletter signup failed: Resend responded 429"],
    ]);
  });

  test("returns a retryable error when the network fails", async () => {
    const offline = new Error("Network unavailable");
    const send = mock(() => Promise.reject(offline));
    const response = await subscribe(
      buildRequest("test@example.com"),
      environment,
      send as unknown as typeof fetch
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "Signup failed. Please request a new code in a minute.",
      message: "",
    });
    expect(logged.mock.calls).toEqual([
      ["Newsletter signup failed: request errored"],
    ]);
  });

  test("answers scripts with JSON, whatever they accept", async () => {
    await Promise.all(
      (
        [
          { Accept: "*/*" },
          { Accept: "*/*", "Sec-Fetch-Mode": "cors" },
          { Accept: NAVIGATION.Accept, "Sec-Fetch-Mode": "same-origin" },
        ] as Record<string, string>[]
      ).map(async (headers) => {
        const response = await subscribe(
          buildRequest("invalid", headers),
          environment
        );
        expect(response.status).toBe(400);
        expect(response.headers.get("Content-Type")).toContain(
          "application/json"
        );
        expect(response.headers.get("Vary")).toBe("Accept, Sec-Fetch-Mode");
      })
    );
  });

  test("sends a native form post back to the form with its outcome", async () => {
    const send = mock(() => Promise.resolve(Response.json({ id: "789" })));
    const cases = [
      [buildRequest("test@example.com", NAVIGATION), environment, "confirm"],
      [buildRequest("invalid", NAVIGATION), environment, "invalid"],
      [buildRequest("test@example.com", NAVIGATION), {}, "unavailable"],
    ] as const;
    await Promise.all(
      cases.map(async ([request, env, outcome]) => {
        const response = await subscribe(
          request,
          env,
          send as unknown as typeof fetch
        );
        expect(response.status).toBe(303);
        expect(response.headers.get("Location")).toBe(
          `http://localhost/?ref=x#newsletter-${outcome}`
        );
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(response.headers.get("Vary")).toBe("Accept, Sec-Fetch-Mode");
        expect(await response.text()).toBe("");
      })
    );
    const failed = await subscribe(
      buildRequest("test@example.com", NAVIGATION),
      environment,
      (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    );
    expect(failed.headers.get("Location")).toBe(
      "http://localhost/?ref=x#newsletter-failed"
    );
  });

  test("falls back to Accept for browsers without Fetch Metadata", async () => {
    const response = await subscribe(
      buildRequest("invalid", {
        Accept: NAVIGATION.Accept,
        Referer: NAVIGATION.Referer,
      }),
      environment
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(
      "http://localhost/?ref=x#newsletter-invalid"
    );
  });

  test("returns native posts to the homepage unless they came from this site", async () => {
    await Promise.all(
      (
        [
          { "Sec-Fetch-Mode": "navigate" },
          { ...NAVIGATION, Referer: "https://example.com/phish" },
          { ...NAVIGATION, Referer: "http://[" },
        ] as Record<string, string>[]
      ).map(async (headers) => {
        const response = await subscribe(
          buildRequest("invalid", headers),
          environment
        );
        expect(response.headers.get("Location")).toBe(
          "http://localhost/#newsletter-invalid"
        );
      })
    );
  });
});
