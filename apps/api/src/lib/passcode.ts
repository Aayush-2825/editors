/** Short secrets a person types. Share link passcodes: argon2id, and SHA-256 for links made before B6a. */
import { createHash, timingSafeEqual } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import type { PasscodeAlgo } from "@repo/shared";

/**
 * OWASP's minimum for argon2id, stated so a change of the library's defaults
 * changes nothing here. `algorithm: 2` is Argon2id (a const enum, which
 * `isolatedModules` cannot import).
 */
const ARGON2ID = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export interface StoredPasscode {
  readonly passcodeHash: string;
  readonly passcodeAlgo: PasscodeAlgo;
}

export const argon2Hash = (secret: string): Promise<string> => hash(secret, ARGON2ID);

/** A hash argon2 cannot parse throws; nobody gets in with it. */
export const argon2Matches = (stored: string, secret: string): Promise<boolean> =>
  verify(stored, secret, ARGON2ID).catch(() => false);

export async function hashPasscode(passcode: string): Promise<StoredPasscode> {
  return { passcodeHash: await argon2Hash(passcode), passcodeAlgo: "argon2id" };
}

function matchesSha256(passcode: string, stored: string, shareLinkId: string): boolean {
  const expected = Buffer.from(stored);
  const actual = Buffer.from(createHash("sha256").update(`${shareLinkId}:${passcode}`).digest("hex"));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Checks a passcode with the algorithm its row names, and no other. `rehash` is
 * what to store instead when the old algorithm matched.
 */
export async function checkPasscode(
  passcode: string,
  link: { readonly id: string; readonly passcodeHash: string; readonly passcodeAlgo: PasscodeAlgo | null },
): Promise<{ ok: boolean; rehash?: StoredPasscode }> {
  switch (link.passcodeAlgo) {
    case "argon2id":
      return { ok: await argon2Matches(link.passcodeHash, passcode) };
    case "sha256": {
      // Hashed before comparing, so a wrong passcode costs what a right one does.
      const rehash = await hashPasscode(passcode);
      return matchesSha256(passcode, link.passcodeHash, link.id) ? { ok: true, rehash } : { ok: false };
    }
    default:
      return { ok: false };
  }
}
