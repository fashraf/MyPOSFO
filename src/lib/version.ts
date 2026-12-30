/**
 * Application version.
 *
 * Bump the major (1.0.0 -> 2.0.0) for a breaking change to the design system,
 * the routing shape, or the service contracts. Bump the minor/patch for
 * everything else.
 */
const BASE_VERSION = '3.3.0';
/* Retest 2026-12-30: production said "v3.3.0" after release v1.13.0, so testers could not tell a new deploy from the old
   one. The deployed release tag (or staging's commit) is shown when the build has one. */
const BUILT = (import.meta.env.VITE_APP_VERSION as string | undefined)?.trim();
export const APP_VERSION = BUILT && BUILT !== 'dev' ? BUILT.replace(/^v/, '') : BASE_VERSION;
export const APP_NAME = 'PosComplete';
