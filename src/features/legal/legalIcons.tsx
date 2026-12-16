import {
  Ban, Bell, Clock, CreditCard, Database, FileSignature, Landmark, LifeBuoy, Lock, Receipt, RotateCcw, Scale, ShieldCheck, Store, Users, Wifi,
  type LucideIcon,
} from 'lucide-react';

/** The icons a summary point can have (the names Ayn offers). */
export const LEGAL_ICONS: Record<string, LucideIcon> = {
  contract: FileSignature, store: Store, users: Users, card: CreditCard, refund: RotateCcw, database: Database, lock: Lock, ban: Ban,
  scale: Scale, landmark: Landmark, wifi: Wifi, receipt: Receipt, support: LifeBuoy, bell: Bell, shield: ShieldCheck, clock: Clock,
};
export const legalIcon = (name: string): LucideIcon => LEGAL_ICONS[name] ?? FileSignature;
