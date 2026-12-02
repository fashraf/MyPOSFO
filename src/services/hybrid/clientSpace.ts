import { HYBRID_TENANT } from '@/config/env';
import { clientCode } from '@/services/clientCode';

/**
 * The browser copy of one business. Every client signs in at the same address, so each one gets its own local copy
 * (named after its client code): one business's data is never shown to, or uploaded for, another.
 */
export function hybridSpace(): string {
  const code = clientCode();
  return code ? `${HYBRID_TENANT}~${code}` : HYBRID_TENANT;
}
