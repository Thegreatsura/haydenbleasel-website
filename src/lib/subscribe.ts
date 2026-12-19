// The Worker's rate limiting binding (SUBSCRIBE_LIMITER in wrangler.jsonc).
export interface RateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

interface NewsletterEnvironment {
  audienceId?: string;
  codes?: {
    getByName: (name: string) => {
      consume: (digest: ArrayBuffer) => Promise<boolean>;
      issue: (digest: ArrayBuffer) => Promise<boolean>;
      recordConsent: (invitation: string) => Promise<void>;
    };
  };
  /** Absent in development and tests, where signups aren't limited. */
  limiter?: RateLimiter;
  token?: string;
}

// A field people never see (newsletter-inline.astro hides it). Scripts that
// fill in every input give themselves away by completing it.
export const HONEYPOT_FIELD = "website";

export const newsletterInvitation =
  "To stay up to date with what I’m building, join my mailing list.";

// The page script reads these as JSON. A native form post (without
// JavaScript, or before the script loads) is sent back to the form at
// `#newsletter-<outcome>` instead, where newsletter-inline.astro shows the
// matching message.
export const outcomes = {
  confirm: {
    error: "",
    message: "Check your email for an 8-digit code. It expires in 15 minutes.",
    status: 202,
  },
  failed: {
    error: "Signup failed. Please request a new code in a minute.",
    message: "",
    status: 502,
  },
  invalid: { error: "Invalid email address", message: "", status: 400 },
  invalidCode: {
    error: "That code is incorrect or expired. Try again or request a new one.",
    message: "",
    status: 400,
  },
  limited: {
    error: "Too many attempts. Please try again in a minute.",
    message: "",
    status: 429,
  },
  subscribed: { error: "", message: "Subscribed!", status: 200 },
  tooLarge: { error: "Signup form is too large.", message: "", status: 413 },
  unavailable: {
    error: "Signup is temporarily unavailable. Please try again later.",
    message: "",
    status: 503,
  },
  unsubscribed: {
    error: "This address was unsubscribed. Your preference hasn’t changed.",
    message: "",
    status: 409,
  },
} as const;

type Outcome = keyof typeof outcomes;

// The page the form was on, if it's on this site; otherwise the homepage.
const returnTo = (request: Request) => {
  const { origin } = new URL(request.url);
  try {
    const referrer = new URL(request.headers.get("Referer") ?? "/", origin);
    if (referrer.origin === origin) {
      return referrer;
    }
  } catch {
    // An unparseable Referer falls back to the homepage.
  }
  return new URL("/", origin);
};

// Browsers mark a form they submit themselves as a navigation, and scripts
// can't fake that header. Clients without Fetch Metadata fall back to whether
// they asked for HTML.
const isNavigation = (request: Request) => {
  const mode = request.headers.get("Sec-Fetch-Mode");
  if (mode) {
    return mode === "navigate";
  }
  return request.headers.get("Accept")?.includes("text/html") ?? false;
};

const respond = (request: Request, outcome: Outcome) => {
  const { status, ...body } = outcomes[outcome];
  const headers = {
    "Cache-Control": "no-store",
    Vary: "Accept, Sec-Fetch-Mode",
  };
  if (!isNavigation(request)) {
    return Response.json(body, { headers, status });
  }
  const location = returnTo(request);
  location.hash = `newsletter-${outcome}`;
  return new Response(null, {
    headers: { ...headers, Location: location.href },
    status: 303,
  });
};

const MAX_FORM_BYTES = 8 * 1024;

// Content-Length can be absent. Bound the bytes we actually consume before
// handing either native URL-encoded posts or multipart submissions to formData.
const readForm = async (request: Request) => {
  if (Number(request.headers.get("Content-Length")) > MAX_FORM_BYTES) {
    return null;
  }
  if (!request.body) {
    return new FormData();
  }

  const bytes = new Uint8Array(MAX_FORM_BYTES);
  let size = 0;
  for await (const chunk of request.body) {
    if (size + chunk.byteLength > MAX_FORM_BYTES) {
      return null;
    }
    bytes.set(chunk, size);
    size += chunk.byteLength;
  }

  return await new Response(bytes.subarray(0, size), {
    headers: { "Content-Type": request.headers.get("Content-Type") ?? "" },
  }).formData();
};

const codePattern = /^\d{8}$/u;
const emailPattern = /^[^\s@,;<>:"\\]+@[-a-z\d.]+\.[a-z\d-]+$/iu;

// Discard the incomplete range at the end of uint32 so all codes are equally likely.
const newCode = () => {
  const range = 100_000_000;
  const random = new Uint32Array(1);
  do {
    crypto.getRandomValues(random);
  } while (random[0] >= Math.floor(2 ** 32 / range) * range);
  return String(random[0] % range).padStart(8, "0");
};

const digest = (value: string) =>
  crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

// Only the private Resend API receives the address. Never log a request URL,
// contact, or provider error body. Only a missing contact permits creation.
const addToList = async (
  email: string,
  audienceId: string,
  token: string,
  send: typeof fetch
): Promise<Outcome> => {
  const contacts = "https://api.resend.com/contacts";
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const lookup = await send(`${contacts}/${encodeURIComponent(email)}`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  let response: Response;
  if (lookup.status === 404) {
    const error: unknown = await lookup.json();
    if (
      !error ||
      typeof error !== "object" ||
      !("name" in error) ||
      error.name !== "not_found"
    ) {
      return "failed";
    }
    response = await send(contacts, {
      body: JSON.stringify({ email, segments: [{ id: audienceId }] }),
      headers,
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } else {
    if (!lookup.ok) {
      return "failed";
    }
    const contact: unknown = await lookup.json();
    if (
      !contact ||
      typeof contact !== "object" ||
      !("unsubscribed" in contact)
    ) {
      return "failed";
    }
    if (contact.unsubscribed === true) {
      return "unsubscribed";
    }
    if (
      contact.unsubscribed !== false ||
      !("id" in contact) ||
      typeof contact.id !== "string" ||
      !contact.id
    ) {
      return "failed";
    }
    // Segment membership is independent of a contact's global opt-out.
    response = await send(
      `${contacts}/${encodeURIComponent(contact.id)}/segments/${encodeURIComponent(audienceId)}`,
      {
        headers,
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      }
    );
  }
  return response.ok ? "subscribed" : "failed";
};

const submit = async (
  email: string,
  code: string,
  { audienceId, codes, token }: NewsletterEnvironment,
  send: typeof fetch
): Promise<Outcome> => {
  if (!(token && audienceId && codes)) {
    console.error(
      "Newsletter signup unavailable: missing Worker configuration"
    );
    return "unavailable";
  }
  // Keep the address and code out of Worker storage and logs.
  const recipient = JSON.stringify([audienceId, email]);
  const key = await digest(recipient);
  const mailbox = codes.getByName(new Uint8Array(key).toHex());
  const value = code || newCode();
  const proof = await digest(`${recipient}:${value}`);
  if (code) {
    if (!(await mailbox.consume(proof))) {
      return "invalidCode";
    }
    const result = await addToList(email, audienceId, token, send);
    if (result === "subscribed") {
      await mailbox.recordConsent(newsletterInvitation);
    }
    return result;
  }
  if (!(await mailbox.issue(proof))) {
    // A repeat request gets the same response without sending another email.
    return "confirm";
  }

  const response = await send("https://api.resend.com/emails", {
    body: JSON.stringify({
      from: "Hayden Bleasel <hayden@newsletter.haydenbleasel.com>",
      subject: "Confirm your newsletter signup",
      text: `Enter this code on haydenbleasel.com to join my mailing list:\n\n${value}\n\nIt expires in 15 minutes. If you didn't request it, you can ignore this email.\n\nHayden`,
      to: [email],
    }),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    console.error(
      `Newsletter signup failed: Resend responded ${response.status}`
    );
    return "failed";
  }
  return "confirm";
};

export const subscribe = async (
  request: Request,
  environment: NewsletterEnvironment,
  send: typeof fetch = fetch
) => {
  const address = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const allowed = await environment.limiter?.limit({ key: address });
  if (allowed?.success === false) {
    return respond(request, "limited");
  }

  let data: FormData | null;
  try {
    data = await readForm(request);
  } catch {
    return respond(request, "invalid");
  }
  if (!data) {
    return respond(request, "tooLarge");
  }
  // Tell a bot it worked, so it has no reason to adapt, and add nobody.
  if (data.get(HONEYPOT_FIELD)) {
    return respond(request, "confirm");
  }
  const email = data.get("email");
  if (
    typeof email !== "string" ||
    email.length > 254 ||
    !emailPattern.test(email.trim())
  ) {
    return respond(request, "invalid");
  }
  const code = data.get("code") ?? "";
  if (typeof code !== "string" || (code && !codePattern.test(code))) {
    return respond(request, "invalidCode");
  }
  try {
    const outcome = await submit(
      email.trim().toLowerCase(),
      code,
      environment,
      send
    );
    return respond(request, outcome);
  } catch {
    console.error("Newsletter signup failed: request errored");
    return respond(request, "failed");
  }
};
