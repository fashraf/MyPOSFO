import { DATA_SOURCE } from '@/config/env';
import { logActivity } from '@/lib/appActivity';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { authService } from '../services/authService';
import { setCurrentMockUser } from '@/services/mock/sessionRef';
import type {
  AuthSession,
  AuthStatus,
  OtpPurpose,
  PendingVerification,
  RegistrationDraft,
} from '../types/auth.types';

interface AuthContextValue {
  status: AuthStatus;
  session: AuthSession | null;
  pending: PendingVerification | null;
  /** True until the stored session has been checked, so routes do not flicker. */
  initialising: boolean;
  /**
   * Step one. Resolves to a session in single-step mode, or a pending
   * verification in two-step. Check with `isAuthSession` before using it.
   */
  requestOtp: (
    identifier: string,
    purpose: OtpPurpose,
    password?: string,
  ) => Promise<AuthSession | PendingVerification>;
  register: (draft: RegistrationDraft) => Promise<PendingVerification>;
  verifyOtp: (code: string) => Promise<AuthSession>;
  resendOtp: () => Promise<void>;
  clearPending: () => void;
  signOut: () => Promise<void>;
  /** Terminal sign-in with a staff PIN (mock mode). */
  signInWithPin: (pin: string, identifier?: string) => Promise<AuthSession>;
  /** Become another predefined persona without a password (demo tooling). */
  switchPersona: (userId: string) => Promise<AuthSession>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Did step one sign us in, or does it still need a code?
 *
 * An AuthSession carries a userId; a PendingVerification does not. Pages use
 * this to decide whether to navigate onward or show the OTP screen.
 */
export function isAuthSession(
  value: AuthSession | PendingVerification,
): value is AuthSession {
  return 'userId' in value;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [pending, setPending] = useState<PendingVerification | null>(null);
  const [initialising, setInitialising] = useState(true);

  /* Restore before rendering any route, so a signed-in person reloading the
     page is not bounced to the login screen for a frame. */
  useEffect(() => {
    void (async () => {
      try {
        const restored = await authService.restore();
        setSession(restored);
      } catch {
        /* A corrupt stored session is the same as no session. */
        setSession(null);
      } finally {
        setInitialising(false);
      }
    })();
  }, []);

  /* The services resolve "who am I" from this, in both modes. */
  useEffect(() => {
    setCurrentMockUser(session?.userId ?? null);
  }, [session?.userId]);

  /**
   * Step one.
   *
   * The server decides whether a code is needed. When it signs us in outright
   * (single-step mode) the session lands here and there is no OTP screen to
   * show; when it returns a verification, the flow continues as before. The
   * caller checks which came back, so restoring two-step needs no change here.
   */
  const requestOtp = useCallback(
    async (identifier: string, purpose: OtpPurpose, password?: string) => {
      const result = await logged('password', identifier, () => authService.requestOtp(identifier, purpose, password), (r) => isAuthSession(r));

      if (isAuthSession(result)) {
        setSession(result);
        setPending(null);
        return result;
      }

      setPending(result);
      return result;
    },
    [],
  );

  const register = useCallback(async (draft: RegistrationDraft) => {
    const verification = await authService.register(draft);
    setPending(verification);
    return verification;
  }, []);

  const verifyOtp = useCallback(
    async (code: string) => {
      if (!pending) {
        throw new Error('No verification is in progress.');
      }

      const result = await logged('code', pending.destination ?? '', () => authService.verifyOtp(pending, code), () => true);

      /* On the server, verifying a sign-up creates the new client and signs its owner in (the token is already
         stored), so the session starts here. The offline demo still sends a new owner to a first sign-in. */
      if (pending.purpose === 'login' || DATA_SOURCE !== 'mock') setSession(result);
      setPending(null);

      return result;
    },
    [pending],
  );

  const resendOtp = useCallback(async () => {
    if (!pending) return;
    setPending(await authService.resendOtp(pending));
  }, [pending]);

  const signOut = useCallback(async () => {
    await authService.signOut();
    logActivity('auth', 'activityLog.signedOut');
    setSession(null);
    setPending(null);
  }, []);

  const signInWithPin = useCallback(async (pin: string, identifier?: string) => {
    const result = await logged('passkey', identifier ?? '', () => authService.signInWithPin(pin, identifier), () => true);
    setPending(null);
    setSession(result);
    return result;
  }, []);

  const switchPersona = useCallback(async (userId: string) => {
    const result = await authService.switchTo(userId);
    setPending(null);
    setSession(result);
    return result;
  }, []);

  const status: AuthStatus = session
    ? 'authenticated'
    : pending
      ? 'awaiting_otp'
      : 'unauthenticated';

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      session,
      pending,
      initialising,
      requestOtp,
      register,
      verifyOtp,
      resendOtp,
      clearPending: () => setPending(null),
      signOut,
      signInWithPin,
      switchPersona,
    }),
    [
      status, session, pending, initialising, requestOtp, register, verifyOtp, resendOtp, signOut,
      signInWithPin, switchPersona,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return context;
}

/** Sign-in steps for the device's activity log: who (email or mobile, masked) and whether it worked. Never the password or code. */
async function logged<T>(how: string, who: string, run: () => Promise<T>, signedIn: (r: T) => boolean): Promise<T> {
  const masked = who.includes('@') ? who.replace(/^(.{2}).*(@.*)$/, '$1•••$2') : who.replace(/^(\d{3})\d+(\d{2})$/, '$1•••$2');
  try {
    const r = await run();
    if (signedIn(r)) logActivity('auth', 'activityLog.signedIn', { detail: `${masked} · ${how}` });
    return r;
  } catch (error) {
    logActivity('auth', 'activityLog.signInFailed', { ok: false, detail: `${masked} · ${how} · ${error instanceof Error ? error.message : String(error)}` });
    throw error;
  }
}
