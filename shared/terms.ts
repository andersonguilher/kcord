// Terms of use and privacy notice every member accepts after signing in.

/**
 * Bump this whenever the text changes in a way members must read again
 * (new data collected, new purpose). Everyone is asked once more for the new version.
 */
export const TERMS_VERSION = 1;

/** What `GET /api/terms` answers for the signed-in member. */
export type TermsStatus = {
  /** The version the server currently requires. */
  version: number;
  /** The version this member accepted, or null while none was. */
  acceptedVersion: number | null;
  /** True when `acceptedVersion` is older than `version`. */
  required: boolean;
};
