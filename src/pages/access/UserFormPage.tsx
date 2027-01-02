import { useCallback, useEffect, useMemo, useState } from 'react';
import { NATIONALITIES } from '@/lib/staffDocs';
import type { TranslationKey } from '@/i18n';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, Minus, Plus, Save, ShieldAlert } from 'lucide-react';
import {
  DatePicker,
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  Checkbox,
  ErrorState,
  FormField,
  InfoHint,
  Input,
  LoadingState,
  PageHeader,
  Select,
  RecordMeta,
  Tooltip,
  ConfirmModal,
} from '@/components/ui';
import { MenuPreview } from '@/features/access/MenuPreview';
import { visibleNavigation } from '@/config/navigation';
import { useHiddenMenu } from '@/services/menuConfigService';
import { PasswordSection, StaffFileSection, type StaffFileValue } from '@/features/access/StaffFile';
import { useToast } from '@/contexts/ToastContext';
import { CommissionBadge } from '@/features/finance/CommissionBadge';
import { useI18n, useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { ROUTES } from '@/routes/paths';
import { branchService, commissionService, roleService, safeCall, userService } from '@/services';
import type { CommissionRule } from '@/types/finance';
import {
  EXTERNAL_FORBIDDEN,
  MODULE_ORDER,
  effectivePermissions,
  originOf,
  permissionsFor,
} from '@/types/permissions';
import type {
  Branch,
  PermissionKey,
  PermissionOrigin,
  Role,
  User,
  UserInput,
  UserStatus,
} from '@/types/permissions';

interface FormState {
  /** One name (no first/last split). Saved as the English and Arabic name. */
  name: string;
  username: string;
  password: string;
  confirmPassword: string;
  passkey: string;
  employeeId: string;
  status: UserStatus;
  roleId: string;
  branchIds: string[];
  defaultBranchId: string;
  phone: string;
  email: string;
  address: string;
  accessExpiresAt: string;
  ticketReference: string;
  extraPermissions: PermissionKey[];
  deniedPermissions: PermissionKey[];
  mustChangePassword: boolean;
  staff: StaffFileValue;
  /** HR-P0-04: off = a staff record only (no sign-in, role or passkey). */
  loginEnabled: boolean;
}

const EMPTY: FormState = {
  name: '',
  username: '',
  password: '',
  confirmPassword: '',
  passkey: '',
  employeeId: '',
  status: 'invited',
  roleId: '',
  branchIds: [],
  defaultBranchId: '',
  phone: '',
  email: '',
  address: '',
  accessExpiresAt: '',
  ticketReference: '',
  extraPermissions: [],
  deniedPermissions: [],
  mustChangePassword: true,
  staff: { nationality: '', jobTitle: '', joinedAt: '', documents: [] },
  loginEnabled: true,
};

const ORIGIN_STYLES: Record<Exclude<PermissionOrigin, 'none'>, string> = {
  inherited: 'bg-brand-50 text-brand-700 ring-brand-100',
  granted: 'bg-success-50 text-success-700 ring-success-100',
  denied: 'bg-danger-50 text-danger-700 ring-danger-100',
};

/** Mobile: Saudi mobile in any common format; email: a real address; username: letters, numbers, . _ - (3+). */
function checkContact(form: { phone: string; email: string; username: string }):
  ['phone' | 'email' | 'username', 'users.invalid.phone' | 'users.invalid.email' | 'users.invalid.username'] | null {
  const phone = form.phone.replace(/[\s-]/g, '');
  if (phone && !/^(?:\+?966|0)?5\d{8}$/.test(phone)) return ['phone', 'users.invalid.phone'];
  const email = form.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return ['email', 'users.invalid.email'];
  const username = form.username.trim();
  if (username && !/^[a-zA-Z0-9._@+-]{3,40}$/.test(username)) return ['username', 'users.invalid.username'];
  return null;
}

function toDateInput(iso: string | null): string {
  return iso ? new Date(iso).toISOString().slice(0, 10) : '';
}

function defaultExpiry(): string {
  const date = new Date();
  date.setDate(date.getDate() + 14);
  return date.toISOString().slice(0, 10);
}

/**
 * `/users/new` and `/users/:id/edit`.
 *
 * Two columns: everything about the person on the left, everything about what
 * they can reach on the right. The right column is not a second form — it is a
 * live answer to "what will this account actually be able to do?", which is the
 * question an administrator is really asking.
 */
export default function UserFormPage({ mode }: { mode: 'create' | 'edit' }) {
  const { t } = useTranslation();
  const hiddenMenu = useHiddenMenu();
  const { language } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();

  const [form, setForm] = useState<FormState>(EMPTY);
  const [roles, setRoles] = useState<Role[]>([]);
  const [commissionRules, setCommissionRules] = useState<CommissionRule[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  /** The form as loaded for an edit: what "changed" is measured against (V119-01). */
  const [initial, setInitial] = useState<FormState | null>(null);
  const [existing, setExisting] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reviewing, setReviewing] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);

    const [roleResult, ruleResult, branchResult] = await Promise.all([
      safeCall(() => roleService.list()),
      safeCall(() => commissionService.rules()),
      safeCall(() => branchService.list()),
    ]);

    if (roleResult.ok) setRoles(roleResult.data);
    if (ruleResult.ok) setCommissionRules(ruleResult.data);
    if (branchResult.ok) setBranches(branchResult.data);

    if (mode === 'edit' && id) {
      const userResult = await safeCall(() => userService.get(id));
      if (userResult.ok) {
        const user = userResult.data;
        setExisting(user);
        const loaded: FormState = {
          ...EMPTY,
          name: user.nameEn || user.nameAr || `${user.firstName} ${user.lastName}`.trim(),
          username: user.username,
          employeeId: user.employeeId,
          status: user.status,
          roleId: user.roleId,
          branchIds: user.branchIds,
          defaultBranchId: user.defaultBranchId ?? '',
          phone: user.phone,
          email: user.email,
          address: user.address,
          accessExpiresAt: toDateInput(user.accessExpiresAt),
          ticketReference: user.ticketReference ?? '',
          extraPermissions: user.extraPermissions,
          deniedPermissions: user.deniedPermissions,
          mustChangePassword: user.mustChangePassword ?? false,
          loginEnabled: user.loginEnabled !== false,
          staff: {
            nationality: user.nationality ?? '',
            jobTitle: user.jobTitle ?? '',
            joinedAt: user.joinedAt ? user.joinedAt.slice(0, 10) : '',
            documents: user.documents ?? [],
          },
        };
        setForm(loaded);
        setInitial(loaded);
      } else {
        setLoadError(userResult.error.message);
      }
    } else if (roleResult.ok && branchResult.ok) {
      /* R-03 (NQA-17): no role is picked for a new user — the owner chooses one on purpose. Nothing is granted
         by default, and Save refuses until a role is chosen. */
      const firstBranch = branchResult.data[0];
      setForm((current) => ({
        ...current,
        roleId: '',
        branchIds: firstBranch ? [firstBranch.id] : [],
        defaultBranchId: firstBranch?.id ?? '',
      }));
    }

    setLoading(false);
  }, [mode, id]);

  useEffect(() => {
    void load();
  }, [load]);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => {
      if (!current[key as string]) return current;
      const next = { ...current };
      delete next[key as string];
      return next;
    });
  }

  const selectedRole = useMemo(
    () => roles.find((role) => role.id === form.roleId),
    [roles, form.roleId],
  );
  const isExternal = selectedRole?.external ?? false;

  /* The permission set the user will actually hold, recomputed as the role or
     the overrides change. Same function the app uses at runtime. */
  const effective = useMemo(
    () =>
      effectivePermissions(
        { extraPermissions: form.extraPermissions, deniedPermissions: form.deniedPermissions },
        selectedRole,
      ),
    [form.extraPermissions, form.deniedPermissions, selectedRole],
  );

  /**
   * Clicking a permission cycles it through the three meaningful states rather
   * than being a plain checkbox, because "off" is ambiguous: it could mean the
   * role never granted it, or that it was deliberately taken away.
   */
  function cyclePermission(key: PermissionKey) {
    const origin = originOf(key, selectedRole, form);

    if (origin === 'inherited') {
      set('deniedPermissions', [...form.deniedPermissions, key]);
      return;
    }
    if (origin === 'denied') {
      set(
        'deniedPermissions',
        form.deniedPermissions.filter((entry) => entry !== key),
      );
      return;
    }
    if (origin === 'granted') {
      set(
        'extraPermissions',
        form.extraPermissions.filter((entry) => entry !== key),
      );
      return;
    }
    set('extraPermissions', [...form.extraPermissions, key]);
  }

  function changeRole(roleId: string) {
    const role = roles.find((candidate) => candidate.id === roleId);
    setForm((current) => ({
      ...current,
      roleId,
      /* Overrides were relative to the old role, so they no longer mean what
         they meant. Clearing is honest; keeping them would be misleading. */
      extraPermissions: [],
      deniedPermissions: [],
      accessExpiresAt:
        role?.external && !current.accessExpiresAt ? defaultExpiry() : current.accessExpiresAt,
    }));
    setErrors({});
  }

  function toggleBranch(branchId: string, checked: boolean) {
    setForm((current) => {
      const branchIds = checked
        ? [...current.branchIds, branchId]
        : current.branchIds.filter((entry) => entry !== branchId);

      return {
        ...current,
        branchIds,
        /* Keep the default valid: if it was just removed, fall back to the
           first branch still assigned. */
        defaultBranchId: branchIds.includes(current.defaultBranchId)
          ? current.defaultBranchId
          : (branchIds[0] ?? ''),
      };
    });
    setErrors({});
  }

  /* Put the cursor on the first field that needs attention, scrolled into view, so the problem is never hidden in a
     long form behind a toast that only says "some fields need attention". */
  function focusFirstError() {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>('main [aria-invalid="true"], main [role="alert"]');
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const control = el.matches('input,select,textarea,button') ? el : el.closest('div')?.querySelector<HTMLElement>('input,select,textarea,button');
      control?.focus({ preventScroll: true });
    });
  }

  function failLocal(field: string, message: string) {
    setErrors({ [field]: message });
    toast.error(t('users.toast.failed'), message);
    focusFirstError();
  }

  /* Save: check the form here first, then (when editing) show every change for confirmation. */
  function save() {
    const signsIn = form.loginEnabled;
    const gainsSignIn = signsIn && existing?.loginEnabled === false;
    if (signsIn && (mode === 'create' || gainsSignIn) && !/^\d{4}$/.test(form.passkey)) return failLocal('passkey', t('users.fields.passkeyRequired'));
    if (!form.name.trim()) return failLocal('name', t('users.fields.nameRequired'));
    if (signsIn && !form.email.trim() && !form.phone.trim() && !form.username.trim()) return failLocal('email', t('users.signInRequired'));
    if (signsIn && !form.roleId) return failLocal('roleId', t('users.fields.chooseRole'));
    const contactProblem = checkContact(form);
    if (contactProblem) return failLocal(contactProblem[0], t(contactProblem[1]));
    if (form.password && form.password !== form.confirmPassword) return failLocal('confirmPassword', t('users.passwordMismatch'));
    if (mode === 'edit' && existing) {
      if (changeRows().length === 0) {
        toast.info(t('users.review.nothing'));
        return;
      }
      setReviewing(true);
      return;
    }
    void commitSave();
  }

  /** What Save will change on an existing person: label, from, to. Passwords and the passkey show only "changed".
      V119-01: compared against the form exactly as it was loaded, field by field, including the staff file (address,
      nationality, job title, joining date, documents) and sign-in settings — those were missing, so a change to only
      them read as "Nothing has changed" and was never saved, and a mixed change listed only the name. */
  function changeRows(): [string, string, string][] {
    if (!existing || !initial) return [];
    const roleName = (rid: string) => { const r = roles.find((x) => x.id === rid); return r ? (language === 'ar' ? r.nameAr : r.nameEn) : rid; };
    const branchNames = (ids: string[]) => ids.map((b) => { const x = branches.find((y) => y.id === b); return x ? (language === 'ar' ? x.nameAr : x.nameEn) : b; }).join(', ');
    const rows: [string, string, string][] = [
      [t('users.fields.name'), existing.nameEn || existing.nameAr, form.name],
      [t('users.fields.username'), existing.username, form.username],
      [t('users.fields.email'), existing.email, form.email],
      [t('users.fields.phone'), existing.phone, form.phone],
      [t('users.fields.employeeId'), existing.employeeId, form.employeeId],
      [t('users.fields.role'), roleName(existing.roleId), roleName(form.roleId)],
      [t('users.fields.branch'), branchNames(existing.branchIds), branchNames(form.branchIds)],
      [t('users.fields.status'), t(`users.status.${existing.status}`), t(`users.status.${form.status}`)],
    ];
    const yesNo = (v: boolean) => (v ? t('common.yes') : t('common.no'));
    const docs = (list: FormState['staff']['documents']) => list.map((d) => `${t(`staff.docs.${d.kind}.short` as TranslationKey)} ${d.number ?? ''} ${d.expiresAt ?? ''}`.trim()).join(' · ');
    const natName = (code: string) => { const n = NATIONALITIES.find((x) => x.code === code); return n ? (language === 'ar' ? n.ar : n.en) : code; };
    rows.push(
      [t('users.fields.address'), initial.address, form.address],
      [t('staff.nationality'), natName(initial.staff.nationality), natName(form.staff.nationality)],
      [t('staff.jobTitle'), initial.staff.jobTitle, form.staff.jobTitle],
      [t('staff.joinedAt'), initial.staff.joinedAt, form.staff.joinedAt],
      [t('staff.documents'), docs(initial.staff.documents), docs(form.staff.documents)],
      [t('users.fields.defaultBranch'), branchNames(initial.defaultBranchId ? [initial.defaultBranchId] : []), branchNames(form.defaultBranchId ? [form.defaultBranchId] : [])],
      [t('users.fields.expiry'), initial.accessExpiresAt, form.accessExpiresAt],
      [t('users.fields.ticket'), initial.ticketReference, form.ticketReference],
      [t('users.loginEnabled.label'), yesNo(initial.loginEnabled), yesNo(form.loginEnabled)],
      [t('staff.password.mustChange'), yesNo(initial.mustChangePassword), yesNo(form.mustChangePassword)],
    );
    const out = rows.filter(([, a, b]) => (a ?? '').trim() !== (b ?? '').trim());
    if (form.password) out.push([t('users.review.password'), '••••', t('users.review.changed')]);
    if (form.passkey) out.push([t('users.review.passkey'), '••••', t('users.review.changed')]);
    if (JSON.stringify(existing.extraPermissions) !== JSON.stringify(form.extraPermissions) || JSON.stringify(existing.deniedPermissions) !== JSON.stringify(form.deniedPermissions))
      out.push([t('users.review.permissions'), '', t('users.review.changed')]);
    return out;
  }

  async function commitSave() {
    setReviewing(false);

    setSaving(true);
    setErrors({});

    const name = form.name.trim().replace(/\s+/g, ' ');
    const [firstWord, ...rest] = name.split(' ');
    const input: UserInput = {
      firstName: firstWord ?? '',
      lastName: rest.join(' '),
      nameAr: name,
      nameEn: name,
      username: form.username,
      email: form.email,
      phone: form.phone,
      address: form.address,
      employeeId: form.employeeId,
      roleId: form.roleId,
      defaultBranchId: form.defaultBranchId || null,
      branchIds: form.branchIds,
      status: form.status,
      extraPermissions: form.extraPermissions,
      deniedPermissions: form.deniedPermissions,
      accessExpiresAt: form.accessExpiresAt
        ? new Date(`${form.accessExpiresAt}T00:00:00.000Z`).toISOString()
        : null,
      ticketReference: form.ticketReference.trim() || null,
      password: form.password || undefined,
      passkey: form.passkey || undefined,
      mustChangePassword: form.mustChangePassword,
      loginEnabled: form.loginEnabled,
      nationality: form.staff.nationality || undefined,
      jobTitle: form.staff.jobTitle,
      joinedAt: form.staff.joinedAt || null,
      documents: form.staff.documents,
    };

    const result = await safeCall(() =>
      mode === 'edit' && id ? userService.update(id, input) : userService.create(input),
    );

    setSaving(false);

    if (result.ok) {
      toast.success(mode === 'edit' ? t('users.toast.updated') : t('users.toast.created'));
      navigate(ROUTES.users);
      return;
    }

    if (result.error.fieldErrors) {
      setErrors(
        Object.fromEntries(
          Object.entries(result.error.fieldErrors)
            .filter(([, messages]) => messages.length > 0)
            .map(([field, messages]) => [field, messages[0]]),
        ),
      );
      focusFirstError();
    }
    /* Name the problem, not only "some fields need attention". */
    const first = Object.values(result.error.fieldErrors ?? {}).find((m) => m.length > 0)?.[0];
    toast.error(t('users.toast.failed'), first ?? result.error.message);
  }

  if (loading) return <LoadingState className="py-24" />;
  if (loadError) return <ErrorState description={loadError} onRetry={() => void load()} />;

  const displayName = form.name.trim() || t('users.newTitle');

  return (
    <div className="space-y-4">
      <ConfirmModal
        open={reviewing}
        title={t('users.review.title')}
        description={t('users.review.description', { name: displayName })}
        confirmLabel={t('users.review.confirm')}
        variant="primary"
        loading={saving}
        onCancel={() => setReviewing(false)}
        onConfirm={() => void commitSave()}
      >
        <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
          {changeRows().map(([label, from, to]) => (
            <li key={label} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 px-3 py-2 text-sm">
              <span className="text-ink-500">{label}</span>
              <span className="min-w-0">
                {from && <span className="block truncate text-ink-400 line-through">{from}</span>}
                <span className="block truncate font-medium text-ink-900">{to || '—'}</span>
              </span>
            </li>
          ))}
        </ul>
      </ConfirmModal>
      <PageHeader
        back={{ label: t('users.title'), onClick: () => navigate(ROUTES.users) }}
        title={mode === 'edit' ? t('users.editTitle') : t('users.newTitle')}
        description={mode === 'edit' ? t('users.editDescription') : t('users.newDescription')}
        actions={
          <>
            <Button variant="outline" onClick={() => navigate(ROUTES.users)} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button leadingIcon={<Save />} onClick={save} loading={saving}>
              {t('common.saveChanges')}
            </Button>
          </>
        }
      />

      {/* col-8 / col-4 */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* Personal */}
          <Card>
            <CardBody className="space-y-4">
              <h2 className="border-b border-dotted border-ink-200 pb-2 text-xs font-semibold uppercase tracking-wider text-ink-600">
                {t('users.sections.personal')}
              </h2>

              <div className="flex items-center gap-4">
                <Avatar name={displayName} size="lg" />
                <div className="min-w-0">
                  <p className="truncate text-md font-semibold text-ink-900">{displayName}</p>
                  <p className="text-sm text-ink-400">
                    {selectedRole ? (language === 'ar' ? selectedRole.nameAr : selectedRole.nameEn) : '—'}
                  </p>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <FormField label={t('users.fields.name')} required error={errors.name ?? errors.nameEn ?? errors.firstName} className="sm:col-span-2">
                  <Input value={form.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" data-testid="user-name" />
                </FormField>
                <FormField label={t('users.fields.employeeId')} showOptional>
                  <Input dir="ltr" value={form.employeeId} onChange={(e) => set('employeeId', e.target.value)} />
                </FormField>
              </div>
            </CardBody>
          </Card>

          {/* Contact */}
          <Card>
            <CardBody className="space-y-4">
              <h2 className="border-b border-dotted border-ink-200 pb-2 text-xs font-semibold uppercase tracking-wider text-ink-600">
                {t('users.sections.contact')}
              </h2>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={t('users.fields.phone')} error={errors.phone}>
                  <Input dir="ltr" inputMode="tel" placeholder="05xxxxxxxx" value={form.phone} onChange={(e) => set('phone', e.target.value)}
                         onBlur={() => { const p = checkContact({ ...form, email: '', username: '' }); if (p) setErrors((c) => ({ ...c, phone: t(p[1]) })); }} />
                </FormField>
                <FormField label={t('users.fields.email')} error={errors.email}>
                  <Input type="email" dir="ltr" value={form.email} onChange={(e) => set('email', e.target.value)}
                         onBlur={() => { const p = checkContact({ ...form, phone: '', username: '' }); if (p) setErrors((c) => ({ ...c, email: t(p[1]) })); }} />
                </FormField>
                <FormField label={t('users.fields.address')} showOptional className="sm:col-span-2">
                  <Input value={form.address} onChange={(e) => set('address', e.target.value)} />
                </FormField>
              </div>
            </CardBody>
          </Card>
          {/* Account */}
          <Card>
            <CardBody className="space-y-4">
              <h2 className="border-b border-dotted border-ink-200 pb-2 text-xs font-semibold uppercase tracking-wider text-ink-600">
                {t('users.sections.account')}
              </h2>

              <div className="rounded-md border border-ink-200 px-3 py-2.5" data-testid="user-login-enabled">
                <Checkbox
                  checked={form.loginEnabled}
                  onChange={(e) => setForm((current) => ({ ...current, loginEnabled: e.target.checked }))}
                  label={t('users.loginEnabled.label')}
                />
                <p className="mt-1 text-xs text-ink-500">{t(form.loginEnabled ? 'users.loginEnabled.onHelp' : 'users.loginEnabled.offHelp')}</p>
              </div>
              {form.loginEnabled && <p className="rounded-md bg-ink-50 px-3 py-2 text-sm text-ink-600">{t('users.signInHint')}</p>}
              <div className={form.loginEnabled ? 'grid gap-4 sm:grid-cols-2' : 'hidden'}>
                <FormField
                  label={t('users.fields.username')}
                  showOptional
                  error={errors.username}
                  help={t('users.fields.usernameHint')}
                >
                  <Input dir="ltr" value={form.username} onChange={(e) => set('username', e.target.value)}
                         onBlur={() => { const p = checkContact({ ...form, phone: '', email: '' }); if (p) setErrors((c) => ({ ...c, username: t(p[1]) })); }} />
                </FormField>

                <PasswordSection
                  mode={mode}
                  password={form.password}
                  confirm={form.confirmPassword}
                  mustChange={form.mustChangePassword}
                  errors={errors}
                  passwordChangedAt={existing?.passwordChangedAt}
                  onChange={(patch) =>
                    setForm((current) => ({
                      ...current,
                      ...(patch.password !== undefined ? { password: patch.password } : {}),
                      ...(patch.confirm !== undefined ? { confirmPassword: patch.confirm } : {}),
                      ...(patch.mustChange !== undefined ? { mustChangePassword: patch.mustChange } : {}),
                    }))
                  }
                />

                <FormField
                  label={t('users.fields.passkey')}
                  required={mode === 'create'}
                  error={errors.passkey}
                  help={mode === 'create' ? t('users.fields.passkeyHint') : existing?.passkeyHash ? t('users.fields.passkeyKeep') : t('users.fields.passkeyHint')}
                >
                  <Input
                    dir="ltr"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                    className="tabular tracking-[0.5em]"
                    value={form.passkey}
                    placeholder="••••"
                    onChange={(e) => set('passkey', e.target.value.replace(/\D/g, '').slice(0, 4))}
                  />
                </FormField>

                <FormField label={t('users.fields.status')}>
                  <Select
                    value={form.status}
                    onChange={(value) => set('status', value as UserStatus)}
                    options={[
                      { value: 'invited', label: t('users.status.invited') },
                      { value: 'active', label: t('users.status.active') },
                      { value: 'suspended', label: t('users.status.suspended') },
                    ]}
                  />
                </FormField>
              </div>
            </CardBody>
          </Card>

          {/* Business access */}
          <Card>
            <CardBody className="space-y-4">
              <h2 className="border-b border-dotted border-ink-200 pb-2 text-xs font-semibold uppercase tracking-wider text-ink-600">
                {t('users.sections.access')}
              </h2>

              {form.loginEnabled && <FormField
                label={t('users.fields.role')}
                required
                error={errors.roleId}
                help={t('users.fields.roleHint')}
              >
                <Select
                  value={form.roleId}
                  onChange={(value) => changeRole(value)}
                  placeholder={t('users.fields.chooseRole')}
                  data-testid="user-role"
                  /* R-03: only roles that open something in this business (no Kitchen / KDS in a salon); a role the
                     user already has always stays in the list. */
                  options={roles.filter((role) => role.id === form.roleId || role.kind === 'owner' || visibleNavigation(role.permissions, hiddenMenu).length > 0).map((role) => ({
                    value: role.id,
                    label: role.external
                      ? `${language === 'ar' ? role.nameAr : role.nameEn} — ${t('users.external.badge')}`
                      : language === 'ar'
                        ? role.nameAr
                        : role.nameEn,
                  }))}
                />
              </FormField>}

              <div className="space-y-1.5">
                <span className="flex items-center gap-1.5 text-sm font-medium text-ink-700">
                  {t('users.fields.branch')}
                  <InfoHint content={t('users.fields.branchHint')} />
                </span>
                <div className="grid gap-2 sm:grid-cols-2">
                  {branches.map((branch) => (
                    <div key={branch.id} className="rounded-md border border-ink-200 px-3 py-2.5">
                      <Checkbox
                        checked={form.branchIds.includes(branch.id)}
                        onChange={(e) => toggleBranch(branch.id, e.target.checked)}
                        label={language === 'ar' ? branch.nameAr : branch.nameEn}
                        description={branch.code}
                      />
                    </div>
                  ))}
                </div>
                {errors.branchIds && (
                  <p className="text-xs text-danger-600">{errors.branchIds}</p>
                )}
              </div>

              <FormField
                label={t('users.fields.defaultBranch')}
                error={errors.defaultBranchId}
                help={t('users.fields.defaultBranchHint')}
              >
                <Select
                  value={form.defaultBranchId}
                  onChange={(value) => set('defaultBranchId', value)}
                  options={branches
                    .filter((branch) => form.branchIds.includes(branch.id))
                    .map((branch) => ({
                      value: branch.id,
                      label: language === 'ar' ? branch.nameAr : branch.nameEn,
                    }))}
                />
              </FormField>

              {isExternal && (
                <div className="space-y-4 rounded-md border border-info-100 bg-info-50/60 p-4">
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-info-600" />
                    <div className="space-y-0.5">
                      <p className="text-base font-medium text-info-800">
                        {t('users.external.title')}
                      </p>
                      <p className="text-sm text-info-700">{t('users.external.description')}</p>
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField
                      label={t('users.fields.expiry')}
                      required
                      error={errors.accessExpiresAt}
                    >
                      <DatePicker
                size="sm"
                value={form.accessExpiresAt}
                onChange={(value) => set('accessExpiresAt', value)}
                />
                    </FormField>

                    <FormField
                      label={t('users.fields.ticket')}
                      required
                      error={errors.ticketReference}
                    >
                      <Input
                        dir="ltr"
                        placeholder="TCK-1234"
                        value={form.ticketReference}
                        onChange={(e) => set('ticketReference', e.target.value)}
                      />
                    </FormField>
                  </div>
                </div>
              )}
            </CardBody>
          </Card>

          {/* Staff file — nationality and the documents that expire */}
          <Card>
            <CardBody className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="border-b border-dotted border-ink-200 pb-2 text-xs font-semibold uppercase tracking-wider text-ink-600">
                  {t('staff.section')}
                </h2>
                <span className="text-xs text-ink-400">{t('staff.sectionHint')}</span>
              </div>
              <StaffFileSection
                value={form.staff}
                roleId={form.roleId}
                errors={errors}
                onChange={(staff) => setForm((current) => ({ ...current, staff }))}
              />
            </CardBody>
          </Card>

        </div>

        {/* col-4 — access */}
        <div className="space-y-4">
          <div className="lg:sticky lg:top-20 lg:space-y-4">
            <MenuPreview permissions={effective} />

            <Card>
              <CardBody className="space-y-3">
                <div>
                  <h2 className="text-base font-semibold text-ink-900">
                    {t('users.sections.permissions')}
                  </h2>
                  <p className="mt-0.5 text-xs text-ink-500">{t('users.origin.legend')}</p>
                </div>

                {/* Legend — the three states are meaningless without it */}
                <div className="flex flex-wrap gap-1.5">
                  {(['inherited', 'granted', 'denied'] as const).map((origin) => (
                    <Tooltip key={origin} content={t(`users.origin.${origin}Hint`)}>
                      <Badge
                        tone={
                          origin === 'inherited'
                            ? 'brand'
                            : origin === 'granted'
                              ? 'success'
                              : 'danger'
                        }
                      >
                        {t(`users.origin.${origin}`)}
                      </Badge>
                    </Tooltip>
                  ))}
                </div>

                {errors.extraPermissions && (
                  <Alert tone="danger" compact>
                    {errors.extraPermissions}
                  </Alert>
                )}

                <div className="max-h-[32rem] space-y-3 overflow-y-auto pe-1">
                  {MODULE_ORDER.map((module) => {
                    const permissions = permissionsFor(module);
                    const anyHeld = permissions.some((permission) =>
                      effective.includes(permission.key),
                    );

                    return (
                      <div key={module}>
                        <p
                          className={cn(
                            'pb-1 text-2xs font-semibold uppercase tracking-wider',
                            anyHeld ? 'text-ink-600' : 'text-ink-300',
                          )}
                        >
                          {t(`modules.${module}`)}
                        </p>

                        <div className="flex flex-wrap gap-1.5">
                          {permissions.map((permission) => {
                            const origin = originOf(permission.key, selectedRole, form);
                            const blocked =
                              isExternal && EXTERNAL_FORBIDDEN.includes(permission.key);

                            return (
                              <button
                                key={permission.key}
                                type="button"
                                disabled={blocked}
                                onClick={() => cyclePermission(permission.key)}
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-medium ring-1 ring-inset transition-colors',
                                  origin === 'none'
                                    ? 'bg-surface text-ink-400 ring-ink-200 hover:text-ink-600'
                                    : ORIGIN_STYLES[origin],
                                  blocked && 'cursor-not-allowed opacity-50',
                                )}
                              >
                                {origin === 'denied' ? (
                                  <Minus aria-hidden className="h-2.5 w-2.5" />
                                ) : origin !== 'none' ? (
                                  <Check aria-hidden className="h-2.5 w-2.5" />
                                ) : (
                                  <Plus aria-hidden className="h-2.5 w-2.5" />
                                )}
                                {t(`actions.${permission.action}`)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </CardBody>
            </Card>
          </div>
        </div>
      </div>

      {existing && mode === 'edit' && (
        <div className="flex flex-wrap items-center gap-3">
          {/* Whether this person earns commission belongs on their record, not
              only on a finance screen their manager may never open. */}
          <CommissionBadge rules={commissionRules} userId={existing.id} variant="full" />

          <RecordMeta
            createdAt={existing.createdAt}
            updatedAt={existing.updatedAt}
            variant="inline"
          />
        </div>
      )}
    </div>
  );
}
