import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "../env";

/**
 * Constant-time verification of the shared internal service-to-service key.
 * Hashing both values to fixed-length 32-byte SHA-256 digests prevents timing
 * side channels on key length or matching prefixes.
 */
export function isValidInternalApiKey(provided: unknown, expected: string = env.INTERNAL_API_KEY): boolean {
  if (typeof provided !== "string" || provided.length === 0 || expected.length === 0) {
    return false;
  }
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}
