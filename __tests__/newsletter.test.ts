import { describe, expect, mock, test } from "bun:test";
import path from "node:path";

import { initNewsletter } from "../src/lib/newsletter";
import { outcomes } from "../src/lib/subscribe";
import { flush, query, useDom } from "./support/dom";

useDom();

const COMPONENT = path.join(
  import.meta.dir,
  "../src/components/newsletter-inline.astro"
);

// The parts of newsletter-inline.astro the script reads, in the same order: a
// notice for each outcome of a native post, then the form and the status line.
const markup = `
  <div data-newsletter-state="idle">
    ${Object.entries(outcomes)
      .map(
        ([outcome, { error, message }]) =>
          `<p data-kind="${error ? "error" : "success"}" data-newsletter-notice id="newsletter-${outcome}">${error || message}</p>`
      )
      .join("")}
    <form action="/api/subscribe" data-newsletter method="POST">
      <input name="email" type="email" />
      <input name="code" type="text" />
      <button title="Subscribe" type="submit">
        <span data-newsletter-button-label>Subscribe</span>
      </button>
    </form>
    <p class="hidden" data-newsletter-status role="status"></p>
    <a href="/" data-newsletter-restart>Start over</a>
  </div>
`;

const reply = (ok: boolean, body: { error?: string; message?: string }) =>
  Promise.resolve({ json: () => Promise.resolve(body), ok });

const setup = (respond: () => Promise<unknown>) => {
  document.body.innerHTML = markup;
  const fetch = mock(respond);
  globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
  initNewsletter();

  const form = query<HTMLFormElement>("form");
  const input = query<HTMLInputElement>("input");
  input.value = "reader@example.com";
  return {
    button: query<HTMLButtonElement>("button"),
    control: query("[data-newsletter-state]"),
    fetch,
    form,
    input,
    label: query("[data-newsletter-button-label]"),
    status: query("[data-newsletter-status]"),
    submit: () => form.dispatchEvent(new Event("submit", { cancelable: true })),
  };
};

const GENERIC_ERROR = "Something went wrong. Please try again.";

describe("newsletter form", () => {
  test("offers the code field without requiring it after a rate-limited native post", () => {
    history.replaceState(null, "", "/#newsletter-limited");
    setup(() => reply(true, {}));

    const code = query<HTMLInputElement>('[name="code"]');
    expect(code.disabled).toBe(false);
    expect(code.required).toBe(false);
    expect(location.hash).toBe("");
  });

  test("does nothing on pages without the form", () => {
    document.body.innerHTML = "<form data-newsletter></form>";

    expect(() => initNewsletter()).not.toThrow();
  });

  test("submits in place and shows the confirmation", async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    const { button, control, fetch, form, input, label, status, submit } =
      setup(() => promise);

    expect(submit()).toBe(false);

    expect(control.dataset.newsletterState).toBe("pending");
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(label.textContent).toBe("Sending…");
    expect(status.classList.contains("hidden")).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [
      string,
      { body: FormData; method: string },
    ];
    expect(url).toBe("https://haydenbleasel.com/api/subscribe");
    expect(init.method).toBe("POST");
    expect(init.body.get("email")).toBe("reader@example.com");

    resolve(await reply(true, { error: "", message: "Subscribed!" }));
    await flush();

    expect(control.dataset.newsletterState).toBe("success");
    expect(status.dataset.kind).toBe("success");
    expect(status.textContent).toBe("Subscribed!");
    expect(status.classList.contains("hidden")).toBe(false);
    expect(label.textContent).toBe("Subscribed");
    expect(button.title).toBe("Subscribed");
    expect(button.disabled).toBe(true);
    expect(button.hasAttribute("aria-busy")).toBe(false);
    expect(input.disabled).toBe(true);
    expect(form.getAttribute("aria-hidden")).toBe("true");
  });

  test("requests the code, retries mistakes and confirms without losing the email", async () => {
    const pending = {
      ok: true,
      status: 202,
      json: () => Promise.resolve(outcomes.confirm),
    };
    const { control, fetch, label, status, submit } = setup(() =>
      Promise.resolve(pending)
    );
    const code = query<HTMLInputElement>('[name="code"]');
    expect(code.disabled).toBe(true);
    submit();
    await flush();
    expect(control.dataset.newsletterState).toBe("confirm");
    expect(status.textContent).toBe(outcomes.confirm.message);
    expect(code.required).toBe(true);
    expect(document.activeElement).toBe(code);
    expect(label.textContent).toBe("Confirm");

    code.value = "00123456";
    fetch.mockImplementationOnce(() => reply(false, outcomes.invalidCode));
    submit();
    await flush();
    expect(status.textContent).toBe(outcomes.invalidCode.error);
    expect(code.disabled).toBe(false);
    expect(label.textContent).toBe("Confirm");

    code.value = "12345678";
    fetch.mockImplementationOnce(() => reply(true, outcomes.subscribed));
    submit();
    await flush();
    const [, init] = fetch.mock.calls[2] as unknown as [
      string,
      { body: FormData },
    ];
    expect(init.body.get("code")).toBe("12345678");
    expect(code.disabled).toBe(true);
    expect(init.body.get("email")).toBe("reader@example.com");
    expect(control.dataset.newsletterState).toBe("success");
    expect(code.value).toBe("");
  });

  test("can restart after a native confirmation prompt", () => {
    history.replaceState(null, "", "/#newsletter-confirm");
    const { input, label } = setup(() => reply(true, outcomes.confirm));
    const code = query<HTMLInputElement>('[name="code"]');
    expect(code.disabled).toBe(false);
    code.value = "123";
    query<HTMLAnchorElement>("[data-newsletter-restart]").click();
    expect(code.disabled).toBe(true);
    expect(code.value).toBe("");
    expect(label.textContent).toBe("Subscribe");
    expect(document.activeElement).toBe(input);
  });

  test.each([outcomes.failed, outcomes.unsubscribed])(
    "clears the consumed code on $status",
    async (outcome) => {
      history.replaceState(null, "", "/#newsletter-confirm");
      const { label, status, submit } = setup(() =>
        Promise.resolve({
          json: () => Promise.resolve(outcome),
          ok: false,
          status: outcome.status,
        })
      );
      const code = query<HTMLInputElement>('[name="code"]');
      code.value = "12345678";
      submit();
      await flush();
      expect(code.disabled).toBe(true);
      expect(code.value).toBe("");
      expect(label.textContent).toBe("Subscribe");
      expect(status.textContent).toBe(outcome.error);
    }
  );

  test("shows the endpoint's error and lets the reader try again", async () => {
    const { button, control, label, status, submit } = setup(() =>
      reply(false, { error: "Invalid email address", message: "" })
    );

    submit();
    await flush();

    expect(control.dataset.newsletterState).toBe("error");
    expect(status.dataset.kind).toBe("error");
    expect(status.textContent).toBe("Invalid email address");
    expect(status.classList.contains("hidden")).toBe(false);
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute("aria-busy")).toBe(false);
    expect(label.textContent).toBe("Subscribe");
  });

  test("hides the notices from an earlier native submit", async () => {
    const { submit } = setup(() => reply(true, { message: "Subscribed!" }));
    const notices = [
      ...document.querySelectorAll<HTMLElement>("[data-newsletter-notice]"),
    ];

    expect(notices.map((notice) => notice.hidden)).toEqual(
      notices.map(() => false)
    );
    submit();
    expect(notices.map((notice) => notice.hidden)).toEqual(
      notices.map(() => true)
    );
    await flush();
  });

  test.each(Object.keys(outcomes))(
    "drops the #newsletter-%s fragment so reloading doesn't repeat it",
    (outcome) => {
      history.replaceState(null, "", `/?ref=x#newsletter-${outcome}`);

      setup(() => reply(true, { message: "Subscribed!" }));

      expect(location.href).toBe("https://haydenbleasel.com/?ref=x");
    }
  );

  // The CSS that hides the form after a native signup selects
  // `.newsletter-notice:target ~ .newsletter-form`, which only matches a
  // notice that comes before the form.
  test("the component renders its notices before the form", async () => {
    const component = await Bun.file(COMPONENT).text();

    expect(component.indexOf("data-newsletter-notice")).toBeGreaterThan(-1);
    expect(component.indexOf("data-newsletter-notice")).toBeLessThan(
      component.indexOf("<form")
    );
  });

  test("leaves other fragments alone", () => {
    history.replaceState(null, "", "/#newsletter-email");

    setup(() => reply(true, { message: "Subscribed!" }));

    expect(location.hash).toBe("#newsletter-email");
  });

  test.each([
    ["a failed response with no error", () => reply(false, {})],
    ["a success response with no message", () => reply(true, {})],
    ["a network failure", () => Promise.reject(new Error("offline"))],
  ])("falls back to a generic error for %s", async (_label, respond) => {
    const { button, control, status, submit } = setup(respond);

    submit();
    await flush();

    expect(control.dataset.newsletterState).toBe("error");
    expect(status.textContent).toBe(GENERIC_ERROR);
    expect(button.disabled).toBe(false);
  });

  test("ignores another submit while one is in flight", async () => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    const { fetch, submit } = setup(() => promise);

    submit();
    submit();
    resolve(await reply(true, { message: "Subscribed!" }));
    await flush();

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("skips the button animation for keyboard submits", async () => {
    const { control, form, submit } = setup(() =>
      reply(false, { error: "Try again" })
    );

    form.dispatchEvent(new Event("keydown"));
    submit();
    expect(control.dataset.motion).toBe("instant");
    await flush();

    form.dispatchEvent(new Event("pointerdown"));
    submit();
    expect(control.dataset.motion).toBe("animate");
    await flush();
  });
});
