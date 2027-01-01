import { useI18n } from '@/i18n';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { branchService, roleService, safeCall, userService } from '@/services';
import { liveServerPermissions } from '@/services/userService';
import { SERVER_CORE } from '@/config/env';
import { setActiveBranchForStock } from '@/services/apiCatalogService';
import { useDataVersion } from '@/services/dataVersion';
import { useAuth } from '@/features/auth/context/AuthContext';
import { tenantById } from '@/services/mock/tenants';
import { effectivePermissions, hasAny, hasPermission } from '@/types/permissions';
import type { Branch, PermissionKey, Role, User } from '@/types/permissions';

/**
 * The signed-in user, their role, and what they can actually do.
 *
 * Every permission check in the application reads from here, so there is one
 * answer to "can they?" rather than a scattering of ad-hoc conditions.
 */
interface SessionContextValue {
  user: User | null;
  role: Role | null;
  branches: Branch[];
  activeBranch: Branch | null;
  setActiveBranch: (branchId: string) => void;
  /**
   * True when the person is looking at the whole business rather than one
   * branch. Kept separate from `activeBranch` being null, which would be
   * ambiguous with "no branch assigned yet".
   */
  viewingAllBranches: boolean;
  setViewingAllBranches: (all: boolean) => void;
  /** The id to pass to services: null means every branch. */
  scopeBranchId: string | null;
  permissions: PermissionKey[];
  can: (key: PermissionKey) => boolean;
  canAny: (keys: PermissionKey[]) => boolean;
  loading: boolean;
  refresh: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null);

  /* Reload when a branch is added or edited. The header picker reads branches
     from here, so without this a new branch would not appear until sign-out. */
  const branchVersion = useDataVersion('branches');

  /*
   * Tell the stock services which branch is active.
   *
   * Stock is physical and belongs to a branch, but the service signatures the
   * screens use have no room for one — they mirror the mock contract. This
   * keeps a module-level copy in step with the session instead, so a delivery
   * or an adjustment knows where it happened without every caller passing it.
   *
   * Without this the branch is null and every stock write is refused.
   */
  useEffect(() => {
    setActiveBranchForStock(activeBranchId);
  }, [activeBranchId]);
  const [viewingAllBranches, setViewingAllBranches] = useState(false);
  const [loading, setLoading] = useState(true);

  /* Who is signed in. A different person — or a different tenant — means a
     different user, role and branch list, so everything below reloads. */
  const { session } = useAuth();
  const sessionKey = session ? `${session.tenantId ?? ''}:${session.userId}` : null;

  const load = useCallback(async () => {
    if (!sessionKey) {
      setUser(null);
      setRole(null);
      setBranches([]);
      setActiveBranchId(null);
      setViewingAllBranches(false);
      setLoading(false);
      return;
    }

    setLoading(true);

    const [userResult, branchResult] = await Promise.all([
      safeCall(() => userService.current()),
      safeCall(() => branchService.list()),
    ]);

    if (userResult.ok) {
      const signedIn = userResult.data;
      const roleResult = await safeCall(() => roleService.get(signedIn.roleId));
      const signedInRole = roleResult.ok ? roleResult.data : null;

      /* Branch isolation: anyone but the owner sees only the branches they are
         assigned to. A branch manager's picker has one entry; the owner's has
         every branch plus "All branches". */
      const allBranches = branchResult.ok ? branchResult.data : [];
      const isOwner = signedInRole?.kind === 'owner';
      const allowed = isOwner
        ? allBranches
        : allBranches.filter((branch) => signedIn.branchIds.includes(branch.id));
      setBranches(allowed);

      setUser(signedIn);
      setRole(signedInRole);

      /* Prefer the user's default branch, then the first branch they can use.
         Leaving it null means every stock read joins against nothing and shows
         zero — which looks like empty shelves rather than a missing selection. */
      setActiveBranchId((current) => {
        if (current && allowed.some((branch) => branch.id === current)) return current;
        return signedIn.defaultBranchId && allowed.some((b) => b.id === signedIn.defaultBranchId)
          ? signedIn.defaultBranchId
          : allowed[0]?.id ?? null;
      });
    } else {
      setUser(null);
      setRole(null);
      setBranches([]);
    }

    setLoading(false);
  }, [sessionKey]);

  /* A new person starts in their own branch, not the previous person's. */
  useEffect(() => {
    setActiveBranchId(null);
    setViewingAllBranches(false);
  }, [sessionKey]);

  useEffect(() => {
    void load();
  }, [load, branchVersion]);

  /* Tenant feature flags trim what any role can reach: a module the plan does
     not include is gone for everyone in that tenant, owner included. */
  const disabledModules = useMemo(
    () => tenantById(session?.tenantId)?.disabledModules ?? [],
    [session?.tenantId],
  );

  /* RBAC-01: with a server behind the app, the server's live list is the truth; re-read on load, every minute and
     when the window comes back, so a revoked permission disappears from the screens too. */
  const [serverPermissions, setServerPermissions] = useState<PermissionKey[] | null>(null);
  /* Until the server has answered once, show nothing that needs a permission (no flash of the browser's older copy);
     no answer (offline till) → the local role decides, as before. */
  const [serverAsked, setServerAsked] = useState(!SERVER_CORE);
  useEffect(() => {
    if (!sessionKey) { setServerPermissions(null); return; }
    let alive = true;
    const read = () => void liveServerPermissions().then((list) => {
      if (!alive) return;
      if (list) setServerPermissions(list);
      setServerAsked(true);
    });
    read();
    const timer = window.setInterval(read, 60_000);
    window.addEventListener('focus', read);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('focus', read); };
  }, [sessionKey, branchVersion]);

  const permissions = useMemo(
    () =>
      /* The server's list stands on its own: a role made or changed on another device (or only on the server) may not be
         in this browser's copy yet, and must not leave the person with an empty menu. */
      user && serverAsked && (serverPermissions || role)
        ? (serverPermissions ?? effectivePermissions(user, role!)).filter((key) => !disabledModules.includes(key.split('.')[0]))
        : [],
    [user, role, disabledModules, serverPermissions, serverAsked],
  );

  /* Dev/test only: the RBAC matrix (qa/rbac_matrix.py) reads exactly what every screen's can() reads. */
  useEffect(() => {
    if (import.meta.env.DEV && typeof window !== 'undefined')
      (window as unknown as Record<string, unknown>).__posSession = { permissions, roleId: role?.id ?? null, userId: user?.id ?? null, loading: loading || !serverAsked };
  }, [permissions, role, user, loading, serverAsked]);

  const value = useMemo<SessionContextValue>(
    () => ({
      user,
      role,
      branches,
      activeBranch: branches.find((branch) => branch.id === activeBranchId) ?? null,
      setActiveBranch: (branchId: string) => {
        setActiveBranchId(branchId);
        setViewingAllBranches(false);
      },
      viewingAllBranches,
      setViewingAllBranches,
      scopeBranchId: viewingAllBranches ? null : activeBranchId,
      permissions,
      can: (key) => hasPermission(permissions, key),
      canAny: (keys) => hasAny(permissions, keys),
      loading: loading || !serverAsked,
      refresh: load,
    }),
    [user, role, branches, activeBranchId, viewingAllBranches, permissions, loading, serverAsked, load],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error('useSession must be used inside <SessionProvider>.');
  }
  return context;
}

/**
 * OPS-P0-08: the signed-in person's name for "posted by / received by / paid by" on documents and journal entries.
 * Never a placeholder: a screen that records who did something takes it from the session.
 */
export function useActorName(): string {
  const { user } = useSession();
  const { language } = useI18n();
  if (!user) return 'System';
  return (language === 'ar' ? user.nameAr || user.nameEn : user.nameEn || user.nameAr) || user.username || 'System';
}
