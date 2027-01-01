import { setActiveTax, type TaxSettings } from '@/types/tax';
import { HYBRID_TENANT } from '@/config/env';
import { activateTenant, captureSlice, forgetStoredCopies, hasStoredTenant, patchSlice, peekStoredSlice } from '@/services/mock/db';
import { hybridSpace } from '@/services/hybrid/clientSpace';
import { setCurrentMockUser } from '@/services/mock/sessionRef';
import { api, refreshSession } from '@/services/apiClient';
import { tokenStore } from '@/services/tokenStore';
import { startServerStore, stopServerStore } from '@/services/hybrid/serverStore';
import type { AuthSession } from '../types/auth.types';
import { apiAuthService, forgetSession, rememberSession } from './apiAuthService';
import { startOutbox, stopOutbox } from '@/services/hybrid/outbox';
import { startDeviceHealth, stopDeviceHealth } from '@/services/telemetry/deviceHealth';

/**
 * Sign-in for hybrid mode: the server signs the person in (email + one-time code), then the browser database of the
 * same business is loaded for the modules not yet on the server. User, role and branch ids match the server seed, so
 * permissions and branches line up.
 */
interface Business {
  nameAr: string; nameEn: string; crNumber: string; vatNumber: string; city: string;
  descriptionAr?: string; descriptionEn?: string; phone?: string; email?: string; website?: string;
  street?: string; district?: string; postalCode?: string; country?: string;
  branches: { id: string; code: string | null; nameAr: string | null; nameEn: string | null; city: string | null; phone?: string | null; addressAr?: string | null; addressEn?: string | null; isActive?: boolean }[];
  users: { id: string; username: string | null; nameAr: string | null; nameEn: string | null; email: string | null; phone: string | null; roleId: string | null; status: string | null; employeeNo?: string | null }[];
}

type AnyRow = Record<string, unknown> & { id: string };
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/**
 * The business as the server's database has it: its profile, branches and people. Done on every sign-in and every
 * reload, so a name, email, mobile or branch is never the browser's guess. What only the browser keeps for a person
 * (staff file, extra permissions) is kept, matched by the person's server id.
 */
async function syncBusiness(fetched?: Promise<Business>): Promise<void> {
  const business = await (fetched ?? api.get<Business>('/api/business'));
  patchSlice<{ users: AnyRow[]; branches: AnyRow[]; branchSettings?: Record<string, Record<string, unknown>> }>('access', (current) => {
    const localUsers = new Map((current.users ?? []).map((u) => [String(u.id), u]));
    /* HR-P0-05: a person created on this device before the server id came back (or an older copy) is matched by
       email / username, so their staff file (nationality, job title, documents) is not dropped on reload. */
    const serverIds = new Set(business.users.map((u) => String(u.id)));
    const byContact = new Map<string, AnyRow>();
    for (const u of current.users ?? []) {
      if (serverIds.has(String(u.id))) continue;
      for (const key of [u.email, u.username]) if (typeof key === 'string' && key.trim()) byContact.set(key.trim().toLowerCase(), u);
    }
    const matchLocal = (u: Business['users'][number]) =>
      localUsers.get(u.id) ?? byContact.get((u.email ?? '').toLowerCase()) ?? byContact.get((u.username ?? '').toLowerCase());
    /* HR-P0-04: staff records without sign-in exist only here (no server account): always kept. */
    const staffOnly = (current.users ?? []).filter((u) => u.loginEnabled === false && !serverIds.has(String(u.id)));
    const localBranches = new Map((current.branches ?? []).map((b) => [String(b.id), b]));
    const branchIds = business.branches.map((b) => b.id);
    const settings = { ...(current.branchSettings ?? {}) };
    for (const b of business.branches) settings[b.id] = { ...(settings[b.id] ?? {}), addressAr: b.addressAr ?? null, addressEn: b.addressEn ?? null };
    return {
      ...current,
      branchSettings: settings,
      branches: business.branches.map((b) => {
        const mine = localBranches.get(b.id) ?? ({} as AnyRow);
        return {
          ...mine, id: b.id, code: b.code ?? `BR-${b.id}`, nameAr: b.nameAr ?? b.nameEn ?? '', nameEn: b.nameEn ?? b.nameAr ?? '',
          city: b.addressEn ?? b.city ?? '', phone: b.phone ?? '', status: b.isActive === false ? 'inactive' : 'active',
          createdAt: mine.createdAt ?? new Date().toISOString(), updatedAt: mine.updatedAt ?? new Date().toISOString(),
        };
      }),
      users: [...business.users.map((u) => {
        const mine = matchLocal(u);
        const name = u.nameEn ?? u.nameAr ?? '';
        const [firstName, ...rest] = name.split(' ');
        const keepBranches = Array.isArray(mine?.branchIds) ? (mine!.branchIds as string[]).filter((b) => branchIds.includes(b)) : [];
        const ownBranches = u.roleId === 'rol_owner' || keepBranches.length === 0 ? branchIds : keepBranches;
        return {
          /* Browser-only extras (staff file, overrides) when this is the same person; nothing from anyone else. */
          address: '', jobTitle: '', joinedAt: null, avatarUrl: null, passkeyHash: null, extraPermissions: [], deniedPermissions: [],
          accessExpiresAt: null, ticketReference: null, documents: [], nationality: undefined, lastActiveAt: null,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          ...(mine ?? {}),
          /* The server's record wins for everything it holds. */
          id: u.id, username: u.username ?? u.email ?? u.phone ?? u.id, nameAr: u.nameAr ?? name, nameEn: u.nameEn ?? name,
          firstName: firstName ?? '', lastName: rest.join(' '), email: u.email ?? '', phone: u.phone ?? '', roleId: u.roleId ?? 'rol_cashier',
          employeeId: s(u.employeeNo ?? mine?.employeeId),
          status: u.status === 'suspended' || u.status === 'expired' ? u.status : 'active',
          branchIds: ownBranches, defaultBranchId: ownBranches.includes(String(mine?.defaultBranchId)) ? mine!.defaultBranchId : (ownBranches[0] ?? null),
        };
      }), ...staffOnly],
    };
  });
  patchSlice<{ profile: Record<string, unknown> }>('company', (current) => ({
    ...current,
    profile: {
      ...current.profile,
      nameAr: business.nameAr || business.nameEn, nameEn: business.nameEn || business.nameAr,
      description: business.descriptionEn || business.descriptionAr || '',
      crNumber: business.crNumber, vatNumber: business.vatNumber, phone: s(business.phone), email: s(business.email), website: s(business.website),
      address: { street: s(business.street), district: s(business.district), city: s(business.city), postalCode: s(business.postalCode), country: s(business.country) },
    },
  }));
  /* WEB-05: until someone saves tax settings, they follow what the business said at registration: VAT registered
     (a VAT number on file) → charge VAT and stamp for ZATCA; not registered → no tax and no Phase 2. Once saved,
     the saved choice always wins. */
  patchSlice<{ settings: TaxSettings; history: unknown[] }>('tax', (current) => {
    if (!current?.settings || current.settings.updatedAt || (current.history ?? []).length > 0) return current;
    const vat = (business.vatNumber ?? '').trim();
    const settings: TaxSettings = vat
      ? { ...current.settings, enabled: true, zatca: current.settings.country === 'SA', registrationNumber: vat }
      : { ...current.settings, enabled: false, zatca: false, registrationNumber: '' };
    setActiveTax(settings);
    return { ...current, settings };
  });
}

/** First time this business is opened on this device: bring along orders still waiting in the old shared copy. */
function adoptWaitingOrders(email: string): boolean {
  if (hybridSpace() === HYBRID_TENANT) return false;
  const oldAccess = peekStoredSlice(HYBRID_TENANT, 'access') as { users?: { email?: string }[] } | undefined;
  if (!email || !oldAccess?.users?.some((u) => (u.email ?? '').trim().toLowerCase() === email)) return false;
  const waiting = peekStoredSlice(HYBRID_TENANT, 'outbox') as { items?: unknown[] } | undefined;
  if (waiting?.items?.length) patchSlice<{ items: unknown[] }>('outbox', (current) => ({ items: [...(current.items ?? []), ...waiting.items!] }));
  return true;
}

async function attach(session: AuthSession): Promise<AuthSession> {
  const space = hybridSpace();
  const firstTime = !hasStoredTenant(space);
  activateTenant(space);
  const email = (session.email ?? '').trim().toLowerCase();
  const adopted = firstTime ? adoptWaitingOrders(email) : false;
  /* The old shared copy (it started from the demo business) and older storage versions are deleted from the device,
     unless it still holds orders taken offline that belong to someone else (they stay until that person signs in). */
  const oldWaiting = (peekStoredSlice(HYBRID_TENANT, 'outbox') as { items?: unknown[] } | undefined)?.items?.length ?? 0;
  if (space !== HYBRID_TENANT && (adopted || oldWaiting === 0)) forgetStoredCopies([HYBRID_TENANT]);
  /* The business is fetched while the store loads (faster start, APP-MOD-02), and applied after it, so the store
     cannot bring back old copies of people, branches or the profile. */
  const business = api.get<Business>('/api/business');
  business.catch(() => undefined);
  /* Every module not yet in its own server tables is loaded from (and saved to) the server store. */
  await startServerStore();
  await syncBusiness(business).catch(() => undefined);
  /* The person signed in is the server's user id (the list above uses the server's ids). */
  const access = captureSlice('access') as { users?: { id: string; email?: string }[] } | undefined;
  const byId = access?.users?.find((u) => u.id === session.userId);
  const byEmail = email ? access?.users?.find((u) => (u.email ?? '').trim().toLowerCase() === email) : undefined;
  const id = byId?.id ?? byEmail?.id ?? session.userId;
  setCurrentMockUser(id);
  if (access?.users?.some((u) => u.id === id)) {
    const now = new Date().toISOString();
    patchSlice<{ users: { id: string; lastActiveAt?: string | null }[] }>('access', (current) => ({
      ...current,
      users: current.users.map((u) => (u.id === id ? { ...u, lastActiveAt: now } : u)),
    }));
  }
  /* Orders taken offline are sent from here on; the session is kept for a restart with no connection. */
  startOutbox();
  startDeviceHealth();
  const out = { ...session, tenantId: space };
  rememberSession(out);
  return out;
}

const isSession = (value: unknown): value is AuthSession =>
  typeof value === 'object' && value !== null && 'userId' in value && 'landingPath' in value;

export const hybridAuthService: typeof apiAuthService = {
  ...apiAuthService,

  async restore() {
    /* After a page load the access token is gone (memory only) but the refresh token remains: renew first, so the
       first call is not a 401 in the console on every reload. */
    if (!tokenStore.getAccessToken() && tokenStore.getRefreshToken()) await refreshSession();
    const session = await apiAuthService.restore();
    return session ? await attach(session) : null;
  },

  async requestOtp(identifier, purpose, password) {
    const result = await apiAuthService.requestOtp(identifier, purpose, password);
    return isSession(result) ? await attach(result) : result;
  },

  async verifyOtp(pending, code) {
    return await attach(await apiAuthService.verifyOtp(pending, code));
  },

  async signInWithPin(pin: string, identifier?: string) {
    return await attach(await apiAuthService.signInWithPin(pin, identifier));
  },

  async signOut() {
    await apiAuthService.signOut();
    forgetSession();
    stopOutbox();
    stopDeviceHealth();
    stopServerStore();
    setCurrentMockUser(null);
  },
};
