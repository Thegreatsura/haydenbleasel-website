import { DurableObject } from "cloudflare:workers";

export { default } from "@astrojs/cloudflare/entrypoints/server";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RECEIPT_TTL = 365 * 24 * HOUR;
const MAX_SENDS = 3;
const MAX_ATTEMPTS = 5;

interface Challenge {
  attempts: number;
  digest: ArrayBuffer;
  expires: number;
}

interface Receipt {
  confirmedAt: number;
  invitation: string;
  source: string;
}

// One object per recipient and segment. The synchronous SQLite-backed KV
// operations keep the check and consumption atomic across Worker instances.
export class NewsletterCodes extends DurableObject {
  async issue(digest: ArrayBuffer) {
    const { storage } = this.ctx;
    const now = Date.now();
    const sent = (storage.kv.get<number[]>("sent") ?? []).filter(
      (time) => time > now - HOUR
    );
    if (sent.length >= MAX_SENDS || sent.some((time) => time > now - MINUTE)) {
      return false;
    }

    storage.kv.put("sent", [...sent, now]);
    storage.kv.put<Challenge>("pending", {
      attempts: MAX_ATTEMPTS,
      digest,
      expires: now + 15 * MINUTE,
    });
    await storage.setAlarm(now + HOUR);
    return true;
  }

  consume(digest: ArrayBuffer) {
    const { kv } = this.ctx.storage;
    const pending = kv.get<Challenge>("pending");
    if (!pending || pending.expires <= Date.now()) {
      return false;
    }
    const valid = crypto.subtle.timingSafeEqual(pending.digest, digest);
    if (valid || pending.attempts === 1) {
      kv.delete("pending");
    } else {
      kv.put("pending", { ...pending, attempts: pending.attempts - 1 });
    }
    return valid;
  }

  // The object name already identifies the recipient and mailing list by
  // digest. Keep only the latest successful confirmation for this signup.
  recordConsent(invitation: string) {
    this.ctx.storage.kv.put<Receipt>("receipt", {
      confirmedAt: Date.now(),
      invitation,
      source: "https://haydenbleasel.com/",
    });
  }

  async alarm() {
    const { storage } = this.ctx;
    const receipt = storage.kv.get<Receipt>("receipt");
    // The one-hour cleanup from issue() always runs before receipt expiry.
    // A later request schedules another cleanup, even if it isn't confirmed.
    if (receipt && receipt.confirmedAt + RECEIPT_TTL > Date.now()) {
      storage.kv.delete("pending");
      storage.kv.delete("sent");
      await storage.setAlarm(receipt.confirmedAt + RECEIPT_TTL);
      return;
    }
    await storage.deleteAll();
  }
}
