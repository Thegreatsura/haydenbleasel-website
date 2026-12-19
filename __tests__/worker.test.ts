import { afterEach, expect, mock, setSystemTime, test } from "bun:test";

import type { DurableObjectState } from "@cloudflare/workers-types";

import { subscribe } from "../src/lib/subscribe";
import { NewsletterCodes } from "../src/worker";

const MINUTE = 60_000;
const start = Date.UTC(2026, 0, 1);

afterEach(() => {
  setSystemTime();
});

const mailbox = () => {
  const entries = new Map<string, unknown>();
  const storage = {
    deleteAll: () => Promise.resolve(entries.clear()),
    kv: {
      delete: (key: string) => entries.delete(key),
      get: (key: string) => entries.get(key),
      put: (key: string, value: unknown) => entries.set(key, value),
    },
    setAlarm: mock((_time: number) => Promise.resolve()),
  };
  const ctx = { storage } as unknown as DurableObjectState;
  return { codes: new NewsletterCodes(ctx, {}), entries, storage };
};

const proof = new Uint8Array(32).buffer;
const wrong = new Uint8Array(32).fill(1).buffer;

test("limits email frequency across resends and clears old challenges", async () => {
  const { codes, entries, storage } = mailbox();
  setSystemTime(start);
  expect(await codes.issue(proof)).toBe(true);
  expect(await codes.issue(wrong)).toBe(false);
  setSystemTime(start + MINUTE);
  expect(await codes.issue(wrong)).toBe(true);
  expect(codes.consume(proof)).toBe(false);
  expect(codes.consume(wrong)).toBe(true);
  setSystemTime(start + 2 * MINUTE);
  expect(await codes.issue(proof)).toBe(true);
  expect(storage.setAlarm).toHaveBeenLastCalledWith(start + 62 * MINUTE);
  setSystemTime(start + 3 * MINUTE);
  expect(await codes.issue(proof)).toBe(false);
  setSystemTime(start + 60 * MINUTE);
  expect(await codes.issue(proof)).toBe(true);
  setSystemTime(start + 120 * MINUTE);
  await codes.alarm();
  expect(entries.size).toBe(0);
});

test("rejects expired codes and locks out a code after five wrong guesses", async () => {
  const { codes } = mailbox();
  setSystemTime(start);
  expect(await codes.issue(proof)).toBe(true);
  setSystemTime(start + 15 * MINUTE);
  expect(codes.consume(proof)).toBe(false);
  expect(await codes.issue(proof)).toBe(true);
  for (const attempt of [1, 2, 3, 4, 5]) {
    expect(codes.consume(wrong), `attempt ${attempt}`).toBe(false);
  }
  expect(codes.consume(proof)).toBe(false);
});

test("the emailed code authorizes exactly one contact write for its address and segment", async () => {
  const mailboxes = new Map<string, NewsletterCodes>();
  const getByName = (key: string) => {
    const codes = mailboxes.get(key) ?? mailbox().codes;
    mailboxes.set(key, codes);
    return {
      consume: (digest: ArrayBuffer) => Promise.resolve(codes.consume(digest)),
      issue: (digest: ArrayBuffer) => codes.issue(digest),
    };
  };
  const send = mock((_url: string, _init: RequestInit) =>
    Promise.resolve(new Response())
  );
  const post = async (email: string, code = "", audienceId = "test-list") => {
    const request = new Request("https://example.com/api/subscribe", {
      body: new URLSearchParams({ code, email }),
      method: "POST",
    });
    const response = await subscribe(
      request,
      { audienceId, codes: { getByName }, token: "test-token" },
      send as unknown as typeof fetch
    );
    return response.status;
  };
  const email = "reader@example.com";
  expect(await post(email)).toBe(202);
  expect(await post(email)).toBe(202);
  expect(send).toHaveBeenCalledTimes(1);
  const [[url, init]] = send.mock.calls;
  expect(url).toBe("https://api.resend.com/emails");
  const message = JSON.parse(String(init.body));
  expect(message.to).toEqual([email]);
  const [code] = message.text.match(/\b\d{8}\b/u);
  expect(await post(email, "bad")).toBe(400);
  expect(await post("other@example.com", code)).toBe(400);
  expect(await post(email, code, "other-list")).toBe(400);
  expect(send).toHaveBeenCalledTimes(1);

  const results = await Promise.all([post(email, code), post(email, code)]);
  expect(results.toSorted()).toEqual([200, 400]);
  expect(send).toHaveBeenCalledTimes(2);
  const [, [contactUrl, contact]] = send.mock.calls;
  expect(contactUrl).toBe("https://api.resend.com/contacts");
  expect(JSON.parse(String(contact.body))).toEqual({
    email,
    segments: [{ id: "test-list" }],
    unsubscribed: false,
  });
});
