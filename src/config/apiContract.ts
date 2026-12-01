/**
 * The API contract this build of the POS speaks (MyPosAPI `ApiContract`): MAJOR.MINOR.
 * Small, compatible server changes move the minor (1.1 → 1.2) and need nothing here. A breaking change moves the
 * major (1 → 2); then this number changes with the matching POS release. Sent as X-Api-Major on every request.
 */
export const API_MAJOR = 1;
