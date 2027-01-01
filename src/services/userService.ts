import { DATA_SOURCE, HYBRID_TENANT, SERVER_CORE, USE_MOCKS } from '@/config/env';
import { api, refreshSession } from './apiClient';
import { branchApi, userApi, userWriteApi, type BranchRow, type SaveBranchBody } from './api';
import { toUser } from './mappers/adminMappers';
import { invalidate } from './dataVersion';
import type {
  Branch,
  PermissionKey,
  Role,
  RoleInput,
  User,
  UserInput,
} from '@/types/permissions';
import { ALL_PERMISSIONS, EXTERNAL_FORBIDDEN } from '@/types/permissions';
import { HttpError } from './http';
import { seedFor } from './mock/seed';
import { currentTenantId, registerSlice } from './mock/db';
import { toLatinDigits, validateNumber } from '@/lib/staffDocs';
import { currentMockUserId } from './mock/sessionRef';
import { compareBy, delay, nextId, notFound, timestamp, validationFailed } from './mock/store';

const currentTenant = (): string => currentTenantId() ?? HYBRID_TENANT;

let roles: Role[] = [];
let users: User[] = [];
let branches: Branch[] = [];
/* The maintenance record of a branch: settings the picker list does not carry. */
let branchSettings: Record<string, Pick<BranchRow, 'addressAr' | 'addressEn' | 'vatRatePercent' | 'pricesIncludeVat' | 'allowNegativeStock'>> = {};

registerSlice('access', {
  capture: () => ({ roles, users, branches, branchSettings }),
  restore: (s: { roles: Role[]; users: User[]; branches: Branch[]; branchSettings?: typeof branchSettings }) => {
    if (!Array.isArray(s.users) || !Array.isArray(s.roles) || !Array.isArray(s.branches)) {
      throw new Error('access snapshot is malformed');
    }
    roles = s.roles;
    users = s.users;
    branches = s.branches;
    branchSettings = s.branchSettings ?? {};
  },
  seed: (tenantId) => {
    const seed = seedFor(tenantId);
    roles = seed.roles;
    users = seed.users;
    branches = seed.branches;
    branchSettings = {};
  },
});

const roleById = (id: string) => roles.find((role) => role.id === id);

/**
 * External accounts belong to the maintenance vendor, not the business, so they
 * are refused anything exposing money or personal data. Enforced here because a
 * check in the form is a hint, not a rule.
 */
function rejectForbiddenExternal(permissions: PermissionKey[], external: boolean): void {
  if (!external) return;

  const offending = permissions.filter((key) => EXTERNAL_FORBIDDEN.includes(key));
  if (offending.length > 0) {
    throw new HttpError({
      status: 422,
      code: 'external_permission_forbidden',
      message:
        'A maintenance account cannot be given access to financial or customer data. Remove those permissions first.',
      fieldErrors: { permissions: offending },
    });
  }
}

export const branchService = {
  /**
   * Every branch picker in the app reads this.
   *
   * It was mock-only, so the branch selector in the header, the device form,
   * the restock page and every report filter showed seed branches regardless
   * of what was in the database. Wiring this one method fixes all of them.
   */
  async list(): Promise<Branch[]> {
    if (!USE_MOCKS) {
      const rows = await branchApi.list();
      return rows.map(toBranch).sort((a, b) => a.nameEn.localeCompare(b.nameEn));
    }

    await delay(120);
    return compareBy(branches, 'nameEn', 'asc');
  },

  /** The full record for the maintenance screen. */
  async manage(): Promise<BranchRow[]> {
    if (!USE_MOCKS) return branchApi.manage();

    await delay(160);
    return compareBy(branches, 'nameEn', 'asc').map((branch) => {
      const settings = branchSettings[branch.id];
      return {
        branchId: branch.id,
        code: branch.code,
        nameAr: branch.nameAr,
        nameEn: branch.nameEn,
        phone: branch.phone || null,
        addressAr: settings?.addressAr ?? null,
        addressEn: settings?.addressEn ?? branch.city,
        isActive: branch.status === 'active',
        vatRatePercent: settings?.vatRatePercent ?? 15,
        pricesIncludeVat: settings?.pricesIncludeVat ?? true,
        allowNegativeStock: settings?.allowNegativeStock ?? false,
        staffCount: users.filter((user) => user.branchIds.includes(branch.id) && user.status === 'active').length,
        deviceCount: 0,
        createdAtUtc: branch.createdAt,
        updatedAtUtc: branch.updatedAt,
      };
    });
  },

  async create(body: SaveBranchBody): Promise<string> {
    if (!USE_MOCKS) {
      const saved = await branchApi.create(body);
      /* Every picker reads branches, so they all need to know. */
      invalidate('branches');
      return saved.branchId;
    }

    await delay(300);
    validateBranch(body);

    /* Connected to a server: the branch is created in the business's database, and keeps the server's number. */
    const serverId = SERVER_CORE ? (await api.post<{ branchId: string }>('/api/business/branches', body)).branchId : null;
    /* The sign-in token lists the branches you may open; renew it so the new branch opens at once (DASH-MAJ-05). */
    if (serverId) await refreshSession().catch(() => false);

    const now = timestamp();
    const created: Branch = {
      id: serverId ?? nextId('brn'),
      code: body.code.trim().toUpperCase(),
      nameAr: body.nameAr.trim(),
      nameEn: body.nameEn.trim(),
      city: body.addressEn?.trim() ?? '',
      phone: body.phone?.trim() ?? '',
      status: body.isActive === false ? 'inactive' : 'active',
      createdAt: now,
      updatedAt: now,
    };
    branches = [...branches, created];
    branchSettings[created.id] = settingsFrom(body);

    /* The owner works everywhere, so a new branch is theirs at once. */
    const ownerRole = roles.find((role) => role.kind === 'owner');
    users = users.map((user) =>
      user.roleId === ownerRole?.id || user.id === currentMockUserId() ? { ...user, branchIds: [...user.branchIds, created.id] } : user,
    );

    invalidate('branches');
    return created.id;
  },

  async update(branchId: string, body: SaveBranchBody): Promise<void> {
    if (!USE_MOCKS) {
      await branchApi.update(branchId, body);
      invalidate('branches');
      return;
    }

    await delay(300);
    const existing = branches.find((branch) => branch.id === branchId);
    if (!existing) throw notFound('Branch', branchId);
    validateBranch(body, branchId);
    if (SERVER_CORE && /^\d+$/.test(branchId)) await api.put(`/api/business/branches/${branchId}`, body);

    branches = branches.map((branch) =>
      branch.id === branchId
        ? {
            ...branch,
            code: body.code.trim().toUpperCase(),
            nameAr: body.nameAr.trim(),
            nameEn: body.nameEn.trim(),
            phone: body.phone?.trim() ?? '',
            city: body.addressEn?.trim() || branch.city,
            status: body.isActive === false ? 'inactive' : 'active',
            updatedAt: timestamp(),
          }
        : branch,
    );
    branchSettings[branchId] = settingsFrom(body);
    invalidate('branches');
  },
};

function validateBranch(body: SaveBranchBody, currentId?: string): void {
  const errors: Record<string, string[]> = {};
  if (!body.code?.trim()) errors.code = ['A branch code is required.'];
  if (!body.nameAr?.trim()) errors.nameAr = ['Arabic name is required.'];
  if (!body.nameEn?.trim()) errors.nameEn = ['English name is required.'];
  const clash = branches.find(
    (branch) => branch.code.toUpperCase() === body.code?.trim().toUpperCase() && branch.id !== currentId,
  );
  if (clash) errors.code = ['Another branch already uses this code.'];
  if (Object.keys(errors).length > 0) throw validationFailed(errors);
}

function settingsFrom(body: SaveBranchBody) {
  return {
    addressAr: body.addressAr ?? null,
    addressEn: body.addressEn ?? null,
    vatRatePercent: body.vatRatePercent ?? 15,
    pricesIncludeVat: body.pricesIncludeVat ?? true,
    allowNegativeStock: body.allowNegativeStock ?? false,
  };
}

/** A branch row to the domain type the pickers use. */
function toBranch(row: Record<string, unknown>): Branch {
  const pick = (k: string) => row[k] ?? row[k.charAt(0).toUpperCase() + k.slice(1)];
  const text = (k: string) => (typeof pick(k) === 'string' ? String(pick(k)) : '');

  return {
    id: text('branchId'),
    code: text('code'),
    nameAr: text('nameAr'),
    nameEn: text('nameEn'),
    /* The API has no city column; the English address is the nearest honest
       stand-in, and empty is better than an invented city. */
    city: text('addressEn'),
    phone: text('phone'),
    status: pick('isActive') === false ? 'inactive' : 'active',
    createdAt: text('createdAtUtc'),
    updatedAt: text('updatedAtUtc'),
  } as Branch;
}

/* ---------------------------------------------------------------- RBAC-01: roles on the server
 * Hybrid: the server's roles are the truth — they are what every permission check uses. The Roles page reads them
 * (so the screen shows exactly what is enforced) and saves to them first; only then is the copy here updated. Before,
 * a role edited here never reached the server once a user had been saved with it. */
interface ServerRole { id: string; nameAr: string; nameEn: string; descriptionEn?: string | null; builtIn: boolean; external: boolean; owner: boolean; permissions: string[] }
async function serverRoles(): Promise<ServerRole[] | null> {
  if (!SERVER_CORE) return null;
  const r = await api.get<{ roles: ServerRole[] }>('/api/access/roles');
  return r.roles;
}
function mergeServerRoles(list: ServerRole[]): void {
  const now = timestamp();
  const known = new Set(ALL_PERMISSIONS as string[]);
  /* Roles made here that the server has not seen yet stay listed (they reach it when saved or first given to someone). */
  const localOnly = roles.filter((r) => !list.some((sr) => sr.id === r.id));
  roles = [...localOnly, ...list.map((sr) => {
    const local = roles.find((r) => r.id === sr.id);
    const kind = sr.owner ? 'owner' : local?.kind ?? (sr.builtIn ? 'manager' : 'custom');
    return {
      ...(local ?? { status: 'active' as const, createdAt: now }),
      id: sr.id, kind, nameAr: sr.nameAr, nameEn: sr.nameEn, description: local?.description ?? sr.descriptionEn ?? '',
      permissions: (sr.owner ? ALL_PERMISSIONS : sr.permissions.filter((k) => known.has(k))) as PermissionKey[],
      builtIn: sr.builtIn, external: sr.external, updatedAt: local?.updatedAt ?? now,
    } as Role;
  })];
}
async function saveRoleOnServer(id: string, input: RoleInput): Promise<void> {
  if (!SERVER_CORE) return;
  await api.put(`/api/access/roles/${encodeURIComponent(id)}`, {
    nameAr: input.nameAr.trim(), nameEn: input.nameEn.trim(), descriptionEn: input.description.trim(), descriptionAr: input.description.trim(),
    permissions: input.permissions,
  });
}

/**
 * RBAC-01: what the server will actually let this person do, read fresh (role edits and revocations apply at once on
 * the server, so the screens must follow the same list, not a copy of the role saved in the browser).
 * Null in mock mode or when the server cannot be reached — then the local role decides, as before.
 */
export async function liveServerPermissions(): Promise<PermissionKey[] | null> {
  if (!SERVER_CORE) return null;
  try {
    const me = await api.get<{ roleId: string; permissions: string[] }>('/api/auth/me');
    if (me.roleId === 'rol_owner') return [...ALL_PERMISSIONS];
    const known = new Set<string>(ALL_PERMISSIONS);
    return (me.permissions ?? []).filter((key): key is PermissionKey => known.has(key));
  } catch {
    return null;
  }
}

export const roleService = {
  async list(): Promise<Role[]> {
    await delay(160);
    const fromServer = await serverRoles().catch(() => null);
    if (fromServer) mergeServerRoles(fromServer);
    return compareBy(roles, 'nameEn', 'asc');
  },

  async get(id: string): Promise<Role> {
    await delay(120);
    const role = roleById(id);
    if (!role) throw notFound('Role', id);
    return role;
  },

  async create(input: RoleInput): Promise<Role> {
    await delay(340);

    const errors: Record<string, string[]> = {};
    if (!input.nameAr.trim()) errors.nameAr = ['Arabic name is required.'];
    if (!input.nameEn.trim()) errors.nameEn = ['English name is required.'];
    if (input.permissions.length === 0) {
      errors.permissions = ['Give the role at least one permission, or nobody can use it.'];
    }
    if (roles.some((role) => role.nameEn.trim().toLowerCase() === input.nameEn.trim().toLowerCase())) {
      errors.nameEn = ['Another role already uses this name.'];
    }
    if (Object.keys(errors).length > 0) throw validationFailed(errors);

    rejectForbiddenExternal(input.permissions, input.external);

    const now = timestamp();
    const newId = nextId('rol');
    await saveRoleOnServer(newId, input);
    const created: Role = {
      id: newId,
      kind: 'custom',
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn.trim(),
      description: input.description.trim(),
      permissions: input.permissions,
      status: input.status,
      builtIn: false,
      external: input.external,
      createdAt: now,
      updatedAt: now,
    };

    roles = [...roles, created];
    return created;
  },

  async update(id: string, input: RoleInput): Promise<Role> {
    await delay(340);

    const existing = roleById(id);
    if (!existing) throw notFound('Role', id);

    /* The owner role is deliberately immutable: an owner who can lock
       themselves out of user administration has no way back in. */
    if (existing.kind === 'owner') {
      throw new HttpError({
        status: 409,
        code: 'owner_role_immutable',
        message: 'The owner role always holds every permission and cannot be edited.',
      });
    }

    if (input.permissions.length === 0) {
      throw validationFailed({
        permissions: ['Give the role at least one permission, or nobody can use it.'],
      });
    }

    rejectForbiddenExternal(input.permissions, existing.external);
    await saveRoleOnServer(id, input);

    const updated: Role = {
      ...existing,
      /* Built-in roles keep their names; only permissions are tunable. */
      nameAr: existing.builtIn ? existing.nameAr : input.nameAr.trim(),
      nameEn: existing.builtIn ? existing.nameEn : input.nameEn.trim(),
      description: input.description.trim(),
      permissions: input.permissions,
      status: input.status,
      updatedAt: timestamp(),
    };

    roles = roles.map((role) => (role.id === id ? updated : role));
    return updated;
  },

  async remove(id: string): Promise<void> {
    await delay(280);

    const existing = roleById(id);
    if (!existing) throw notFound('Role', id);

    if (existing.builtIn) {
      throw new HttpError({
        status: 409,
        code: 'builtin_role',
        message: 'Built-in roles cannot be deleted.',
      });
    }

    const assigned = users.filter((user) => user.roleId === id).length;
    if (assigned > 0) {
      throw new HttpError({
        status: 409,
        code: 'role_in_use',
        message: `${assigned} user(s) still hold this role. Move them to another role first.`,
      });
    }

    if (SERVER_CORE) await api.delete(`/api/access/roles/${encodeURIComponent(id)}`);
    roles = roles.filter((role) => role.id !== id);
  },

  /** How many users hold each role — drives the count column and the warning. */
  async usage(): Promise<Record<string, number>> {
    await delay(100);
    return users.reduce<Record<string, number>>((counts, user) => {
      counts[user.roleId] = (counts[user.roleId] ?? 0) + 1;
      return counts;
    }, {});
  },
};

/** The staff-file part of a user record, cleaned for storage. */
function staffFile(input: UserInput, previous?: User): Partial<User> {
  const documents = (input.documents ?? [])
    .map((doc) => ({ ...doc, number: toLatinDigits(doc.number).replace(/\s+/g, ' ').trim() }))
    .filter((doc) => doc.number || doc.expiresAt);
  return {
    nationality: input.nationality || undefined,
    jobTitle: input.jobTitle?.trim() || undefined,
    joinedAt: input.joinedAt || null,
    documents,
    mustChangePassword: input.password ? Boolean(input.mustChangePassword) : (previous?.mustChangePassword ?? false),
    passwordChangedAt: input.password ? timestamp() : (previous?.passwordChangedAt ?? null),
  };
}

/**
 * A passkey is stored as a hash salted with this business's id, so the same 4 digits in another business never
 * match, and two people in one business can be told apart (the digits must be unique within the business).
 */
export async function hashPasskey(pin: string, business: string = currentTenant()): Promise<string> {
  const data = new TextEncoder().encode(`${business}:passkey:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function passkeyFor(input: UserInput, currentId?: string): Promise<string | null | undefined> {
  const pin = (input.passkey ?? '').trim();
  if (!pin) return undefined;
  if (!/^\d{4}$/.test(pin)) throw validationFailed({ passkey: ['The passkey is exactly 4 digits.'] });
  if (/^(\d)\1{3}$/.test(pin) || ['0123', '1234', '2345', '3456', '4567', '5678', '6789', '9876', '4321'].includes(pin)) {
    throw validationFailed({ passkey: ['Too easy to guess. Avoid repeated or running digits.'] });
  }
  void currentId;
  /* Not unique on purpose: a passkey is always typed after the person's username or mobile. */
  return hashPasskey(pin);
}

function validateUser(input: UserInput, currentId?: string): void {
  if (input.loginEnabled === false) {
    /* HR-P0-04: a staff record without sign-in needs a name and a branch — nothing about accounts. */
    const errors: Record<string, string[]> = {};
    if (!input.nameEn.trim() && !input.nameAr.trim() && !input.firstName.trim()) errors.name = ['Enter the person\'s name.'];
    if (input.branchIds.length === 0) errors.branchIds = ['Assign at least one branch.'];
    const number = input.employeeId.trim();
    if (number && users.some((user) => user.employeeId === number && user.id !== currentId)) errors.employeeId = ['Another person already has this employee number.'];
    for (const doc of input.documents ?? []) {
      const check = validateNumber(doc.kind, doc.number);
      if (check === 'empty' && doc.expiresAt) errors[`doc_${doc.kind}`] = ['Enter the document number, or clear the expiry date.'];
      else if (check === 'length') errors[`doc_${doc.kind}`] = ['Use exactly 10 digits.'];
    }
    if (Object.keys(errors).length > 0) throw validationFailed(errors);
    return;
  }

  const errors: Record<string, string[]> = {};

  if (!input.nameEn.trim() && !input.nameAr.trim()) errors.name = ['Enter the name.'];

  /* Sign-in works with the email, the mobile or the username: at least one is needed. */
  const username = input.username.trim().toLowerCase();
  const phone = input.phone.trim();
  if (!username && !input.email.trim() && !phone) {
    errors.email = ['Enter an email, a mobile number or a username so this person can sign in.'];
  } else if (!username) {
    /* none typed: the email or mobile becomes the username */
  } else if (!/^[a-z0-9._@+-]{3,}$/.test(username)) {
    /* Accounts made by Ayn or by sign-up use the email as the username, so @ and + are allowed. */
    errors.username = ['At least 3 characters: letters, numbers, dot, dash, underscore or an email address.'];
  } else if (users.some((user) => user.username.toLowerCase() === username && user.id !== currentId)) {
    errors.username = ['Another user already has this username.'];
  }

  const mobileKey = (v: string) => v.replace(/\D/g, '').slice(-9);
  if (phone) {
    if (mobileKey(phone).length < 9) errors.phone = ['Enter a valid mobile number (e.g. 05xxxxxxxx).'];
    else if (users.some((user) => user.phone && mobileKey(user.phone) === mobileKey(phone) && user.id !== currentId)) errors.phone = ['Another user already uses this mobile number.'];
  }

  const email = input.email.trim().toLowerCase();
  if (!email) {
    /* optional */
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = ['Enter a valid email address.'];
  } else if (users.some((user) => user.email.toLowerCase() === email && user.id !== currentId)) {
    errors.email = ['Another user already uses this email.'];
  }

  /* Password is required on create only; blank on edit keeps the current one. */
  if (!currentId) {
    if (!input.password) {
      errors.password = ['Set a password so this person can sign in.'];
    } else if (input.password.length < 8) {
      errors.password = ['Use at least 8 characters.'];
    }
  } else if (input.password && input.password.length < 8) {
    errors.password = ['Use at least 8 characters, or leave it blank to keep the current one.'];
  }

  for (const doc of input.documents ?? []) {
    const check = validateNumber(doc.kind, doc.number);
    if (check === 'empty' && doc.expiresAt) errors[`doc_${doc.kind}`] = ['Enter the document number, or clear the expiry date.'];
    else if (check === 'length') errors[`doc_${doc.kind}`] = ['Use exactly 10 digits.'];
    else if (check === 'prefixId') errors[`doc_${doc.kind}`] = ['A Saudi National ID starts with 1.'];
    else if (check === 'prefixIqama') errors[`doc_${doc.kind}`] = ['An Iqama number starts with 2.'];
  }

  /* HR-P0-05: the employee number is checked here (numbers only, unique), so a typed number is kept or refused —
     never silently replaced. */
  const number = input.employeeId.trim();
  if (number && !/^\d{1,9}$/.test(number)) errors.employeeId = ['Use digits only (up to 9).'];
  else if (number && users.some((user) => user.employeeId === number && user.id !== currentId)) errors.employeeId = ['Another person already has this employee number.'];

  const role = roleById(input.roleId);
  if (!role) {
    errors.roleId = ['Choose a role.'];
  } else if (role.external) {
    if (!input.accessExpiresAt) {
      errors.accessExpiresAt = ['A maintenance account needs an end date.'];
    }
    if (!input.ticketReference?.trim()) {
      errors.ticketReference = ['Record the ticket that justifies this access.'];
    }
    if (input.extraPermissions.some((key) => EXTERNAL_FORBIDDEN.includes(key))) {
      errors.extraPermissions = [
        'A maintenance account cannot hold financial or customer permissions.',
      ];
    }
  }

  if (input.branchIds.length === 0) {
    errors.branchIds = ['Assign at least one branch.'];
  } else if (input.defaultBranchId && !input.branchIds.includes(input.defaultBranchId)) {
    errors.defaultBranchId = ['The default branch must be one of the assigned branches.'];
  }

  if (Object.keys(errors).length > 0) throw validationFailed(errors);
}

/**
 * Hybrid mode: the users list lives in the shared store, but signing in uses the server's own record. Every save on
 * the Users page also saves that record (matched by email), with its role (a role made on the Roles page goes with
 * its permissions), branches, status and, when set, the password. Owner is a role like any other: several owners
 * are fine; the server refuses to leave the business with no active owner.
 */
/** The username to keep: the one typed, else the email, else the mobile digits (the server does the same). */
function signInName(input: UserInput): string {
  return input.username.trim().toLowerCase() || input.email.trim().toLowerCase() || input.phone.replace(/\D/g, '');
}

async function pushUserToServer(user: User, previousEmail: string | null, password?: string, passkey?: string, previousUsername?: string): Promise<string | null> {
  if (!SERVER_CORE) return null;
  const role = roles.find((r) => r.id === user.roleId);
  const body = {
    previousEmail, previousUsername, email: user.email || null, username: user.username, nameAr: user.nameAr, nameEn: user.nameEn, phone: user.phone,
    roleId: user.roleId, status: user.status, password: password || undefined, passkey: passkey || undefined, branchIds: user.branchIds,
    role: role ? { id: role.id, nameAr: role.nameAr, nameEn: role.nameEn, permissions: role.permissions } : undefined,
    /* HR-P0-05: the number typed on the form (the server keeps it, or refuses it — never replaces it). */
    employeeNo: user.employeeId || undefined,
  };
  const saved = previousEmail || previousUsername
    ? await api.put<{ userId?: string }>(`/api/users/${encodeURIComponent(user.id)}`, body)
    : await api.post<{ userId?: string }>('/api/users', body);
  return saved?.userId ? String(saved.userId) : null;
}

export const userService = {
  async list(): Promise<User[]> {
    if (!USE_MOCKS) {
      /* The endpoint returns a plain array; the screens expect the whole list
         rather than a page, so there is nothing to wrap. */
      const rows = await userApi.list({});
      return rows.map(toUser) as never;
    }

    await delay(200);
    return compareBy(users, 'nameEn', 'asc');
  },

  async get(id: string): Promise<User> {
    await delay(140);
    const user = users.find((candidate) => candidate.id === id);
    if (!user) throw notFound('User', id);
    return user;
  },

  /**
   * The signed-in user.
   *
   * Mock mode: whoever the mock auth service signed in. API mode: the user
   * the session belongs to, looked up in the API's user list.
   */
  async current(): Promise<User> {
    const id = currentMockUserId();

    if (!USE_MOCKS) {
      const all = await userService.list();
      const found = all.find((candidate) => candidate.id === id);
      if (found) return found;
      /* Someone added on the server (Ayn, another device) who is not in this browser's copy yet: never fall back to
         another person (the first in the list could be the owner); use the server's own record of who signed in. */
      if (SERVER_CORE) {
        const me = await api.get<{ userId: string; username: string; nameAr: string; nameEn: string; roleId: string; branchIds: string[] }>('/api/auth/me');
        const now = timestamp();
        return {
          id: String(me.userId), firstName: me.nameEn, lastName: '', nameAr: me.nameAr || me.nameEn, nameEn: me.nameEn || me.nameAr,
          username: me.username, email: me.username.includes('@') ? me.username : '', phone: '', address: '', employeeId: '',
          avatarUrl: null, roleId: me.roleId, defaultBranchId: me.branchIds?.[0] ?? null, branchIds: me.branchIds ?? [],
          status: 'active', extraPermissions: [], deniedPermissions: [], lastActiveAt: null, accessExpiresAt: null,
          ticketReference: null, createdAt: now, updatedAt: now,
        } as User;
      }
      throw new HttpError({ status: 401, code: 'not_signed_in', message: 'No user is signed in.' });
    }

    await delay(80);
    const match = id ? users.find((user) => user.id === id) : undefined;
    if (!match) {
      throw new HttpError({ status: 401, code: 'not_signed_in', message: 'No user is signed in.' });
    }
    return match;
  },

  async create(input: UserInput): Promise<User> {
    if (!USE_MOCKS) {
      const saved = await userWriteApi.create(toUserBody(input));
      invalidate('users');
      return userService.get(saved.userId);
    }

    await delay(380);
    validateUser(input);
    const noLogin = input.loginEnabled === false;
    const passkeyHash = noLogin ? null : await passkeyFor(input);

    const now = timestamp();
    const created: User = {
      id: nextId('usr'),
      ...(noLogin ? { loginEnabled: false } : {}),
      passkeyHash: passkeyHash ?? null,
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn.trim() || `${input.firstName} ${input.lastName}`.trim(),
      username: noLogin ? '' : signInName(input),
      email: input.email.trim().toLowerCase(),
      phone: input.phone.trim(),
      address: input.address.trim(),
      employeeId: input.employeeId.trim(),
      avatarUrl: null,
      roleId: noLogin ? '' : input.roleId,
      defaultBranchId: input.defaultBranchId,
      branchIds: input.branchIds,
      status: noLogin ? 'active' : 'invited',
      extraPermissions: input.extraPermissions,
      deniedPermissions: input.deniedPermissions,
      lastActiveAt: null,
      accessExpiresAt: input.accessExpiresAt,
      ticketReference: input.ticketReference,
      ...staffFile(input),
      createdAt: now,
      updatedAt: now,
    };

    /* Hybrid: the sign-in record on the server first, so the person can really sign in (and a refused email, for
       example one used at another business, stops here before anything changes on this device). */
    /* HR-P0-05: keep the server's id for the person, so a reload matches them (their staff file — nationality, job
       title, documents — was dropped because the local id never matched the server's). A staff record without sign-in
       has no server account at all. */
    const serverId = noLogin ? null : await pushUserToServer(created, null, input.password, input.passkey);
    const saved = serverId ? { ...created, id: serverId } : created;
    users = [saved, ...users];
    return saved;
  },

  /**
   * The signed-in person's own name and mobile on the server sign-in record (hybrid and api modes). Without it a name
   * changed on the Profile page lived only in the users list, and the server's name came back on the next sign-in.
   */
  async saveOwnProfileOnServer(input: { nameEn: string; nameAr: string; phone: string; username?: string }): Promise<void> {
    if (DATA_SOURCE === 'mock') return;
    await api.put('/api/business/me', {
      nameEn: input.nameEn.trim(), nameAr: input.nameAr.trim(), phone: input.phone.trim(),
      ...(input.username ? { username: input.username.trim().toLowerCase() } : {}),
    });
  },

  /**
   * My own name and mobile: saved on the server first (anyone may change their own, no Users permission needed),
   * then the same record here, so Profile, Users → Edit and every device show one value.
   */
  async saveOwnProfile(id: string, input: { firstName: string; lastName: string; nameAr: string; nameEn: string; phone: string; username?: string }): Promise<User> {
    const existing = users.find((u) => u.id === id);
    if (!existing) throw notFound('User', id);
    const username = (input.username ?? existing.username ?? '').trim().toLowerCase();
    if (username !== (existing.username ?? '').toLowerCase()) {
      if (!/^[a-z0-9._@+-]{3,40}$/.test(username)) {
        throw new HttpError({ status: 400, code: 'validation', message: 'Username: 3–40 characters: letters, numbers, dot, dash or underscore.', fieldErrors: { username: ['3–40 characters: letters, numbers, dot, dash or underscore.'] } });
      }
      if (users.some((u) => u.id !== id && (u.username ?? '').toLowerCase() === username)) {
        throw new HttpError({ status: 409, code: 'username_taken', message: 'This username is already used by someone else.', fieldErrors: { username: ['This username is already used by someone else.'] } });
      }
    }
    await userService.saveOwnProfileOnServer({ ...input, username: username !== (existing.username ?? '').toLowerCase() ? username : undefined });
    const updated: User = { ...existing, firstName: input.firstName, lastName: input.lastName, nameAr: input.nameAr, nameEn: input.nameEn, phone: input.phone, username: username || existing.username, updatedAt: timestamp() };
    users = users.map((u) => (u.id === id ? updated : u));
    invalidate('users');
    return updated;
  },

  async update(id: string, input: UserInput): Promise<User> {
    if (!USE_MOCKS) {
      await userWriteApi.update(id, toUserBody(input));
      invalidate('users');
      return userService.get(id);
    }

    await delay(380);

    const existing = users.find((user) => user.id === id);
    if (!existing) throw notFound('User', id);

    validateUser(input, id);
    const noLogin = input.loginEnabled === false;
    const passkeyHash = noLogin ? undefined : await passkeyFor(input, id);

    /* The last active owner must stay an owner, or nobody can administer the
       business and the only route back is a support call. */
    const ownerRole = roles.find((role) => role.kind === 'owner');
    if (ownerRole && existing.roleId === ownerRole.id && input.roleId !== ownerRole.id) {
      const remaining = users.filter(
        (user) => user.roleId === ownerRole.id && user.id !== id && user.status === 'active',
      ).length;

      if (remaining === 0) {
        throw new HttpError({
          status: 409,
          code: 'last_owner',
          message: 'This is the only owner. Promote another user before changing this role.',
        });
      }
    }

    const updated: User = {
      ...existing,
      ...(passkeyHash !== undefined ? { passkeyHash } : {}),
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn.trim(),
      username: signInName(input),
      email: input.email.trim().toLowerCase(),
      phone: input.phone.trim(),
      address: input.address.trim(),
      employeeId: input.employeeId.trim(),
      roleId: input.roleId,
      defaultBranchId: input.defaultBranchId,
      branchIds: input.branchIds,
      status: input.status,
      extraPermissions: input.extraPermissions,
      deniedPermissions: input.deniedPermissions,
      accessExpiresAt: input.accessExpiresAt,
      ticketReference: input.ticketReference,
      ...staffFile(input, existing),
      updatedAt: timestamp(),
    };

    if (noLogin) {
      /* A staff record: no account. If this person had one (server id), it is suspended there so nobody can sign in
         with it; the record, its history and pay stay. */
      const record: User = { ...updated, loginEnabled: false, roleId: existing.loginEnabled === false ? '' : updated.roleId, status: updated.status === 'suspended' ? 'suspended' : 'active' };
      if (existing.loginEnabled !== false && /^\d+$/.test(id)) await pushUserToServer({ ...record, status: 'suspended' }, existing.email || null, undefined, undefined, existing.username);
      users = users.map((user) => (user.id === id ? record : user));
      return record;
    }
    if (existing.loginEnabled === false && !/^\d+$/.test(id)) {
      /* A staff record gets a sign-in: the account is created now and the person takes the server's id; what they
         earned and their pay profile move with them. */
      const serverId = await pushUserToServer({ ...updated, loginEnabled: undefined }, null, input.password, input.passkey);
      const moved: User = { ...updated, loginEnabled: undefined, id: serverId ?? id };
      if (serverId && serverId !== id) {
        const { commissionService } = await import('./payrollService');
        commissionService.relabelUser(id, serverId);
      }
      users = users.map((user) => (user.id === id ? moved : user));
      return moved;
    }
    await pushUserToServer({ ...updated, loginEnabled: undefined }, existing.email || null, input.password, input.passkey, existing.username);
    users = users.map((user) => (user.id === id ? { ...updated, loginEnabled: undefined } : user));
    return updated;
  },

  /** Suspend rather than delete, so the audit trail keeps its actor. */
  async setStatus(id: string, status: User['status']): Promise<User> {
    await delay(260);

    const existing = users.find((user) => user.id === id);
    if (!existing) throw notFound('User', id);

    const ownerRole = roles.find((role) => role.kind === 'owner');
    if (ownerRole && existing.roleId === ownerRole.id && status !== 'active') {
      const remaining = users.filter(
        (user) => user.roleId === ownerRole.id && user.id !== id && user.status === 'active',
      ).length;

      if (remaining === 0) {
        throw new HttpError({
          status: 409,
          code: 'last_owner',
          message: 'This is the only active owner. Promote another user before suspending them.',
        });
      }
    }

    const updated: User = { ...existing, status, updatedAt: timestamp() };
    await pushUserToServer(updated, existing.email || null, undefined, undefined, existing.username);
    users = users.map((user) => (user.id === id ? updated : user));
    return updated;
  },

  /** Ends an external account's window immediately, ahead of its expiry. */
  async revokeAccess(id: string): Promise<User> {
    await delay(260);

    const existing = users.find((user) => user.id === id);
    if (!existing) throw notFound('User', id);

    const now = timestamp();
    const updated: User = {
      ...existing,
      status: 'suspended',
      accessExpiresAt: now,
      updatedAt: now,
    };

    users = users.map((user) => (user.id === id ? updated : user));
    return updated;
  },
};


/**
 * Domain input to the API's shape.
 *
 * Branch assignment and permission overrides are not sent: they live in their
 * own tables and have no endpoint yet, so including them here would silently
 * drop them and look like a save that worked.
 */
function toUserBody(source: UserInput) {
  const input = source as unknown as Record<string, unknown>;

  return {
    username: String(input.username ?? ''),
    nameAr: String(input.nameAr ?? ''),
    nameEn: String(input.nameEn ?? ''),
    email: (input.email as string) || null,
    phone: (input.phone as string) || null,
    roleId: String(input.roleId ?? ''),
    status: String(input.status ?? 'active'),
    isExternal: Boolean(input.isExternal),
    accessExpiresOn: (input.accessExpiresAt as string)?.slice(0, 10) || null,
    baseSalaryH: Number(input.baseSalaryH ?? 0),
  };
}
