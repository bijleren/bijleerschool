export interface CredentialStudent {
  id: string;
  first_name: string;
  last_name: string;
  has_pin?: boolean | null;
  credentials_rotated_at?: string | null;
  created_at?: string | null;
}

/**
 * Student codes and QR hashes were publicly readable until the anon-SELECT
 * lockdown (migration 20261130152129, applied 2026-11-30 15:21:29 UTC).
 * Children created after that never had a readable card.
 */
const LEAK_CLOSED_AT = Date.parse('2026-11-30T15:21:29Z');

/**
 * A card from before 30 November: never renewed via "Nieuwe kaart(en)"
 * (credentials_rotated_at is NULL) and the child existed before the fix.
 * Informative only: these cards keep working.
 */
export function hasPreLeakCard(s: CredentialStudent): boolean {
  if (s.credentials_rotated_at) return false;
  if (!s.created_at) return true;
  return Date.parse(s.created_at) < LEAK_CLOSED_AT;
}
