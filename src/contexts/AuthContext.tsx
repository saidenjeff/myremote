import {
  EmailAuthProvider,
  GoogleAuthProvider,
  linkWithCredential,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  type User,
} from 'firebase/auth';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { auth, BOOTSTRAPPED_ADMIN_EMAIL } from '../lib/firebase';
import { verifyAndSyncAdminAccount } from '../lib/sessions';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isAuthorizedAdmin: boolean;
  authError: string | null;
  clearAuthError: () => void;
  loginWithEmail: (email: string, password: string) => Promise<boolean>;
  loginWithGoogle: () => Promise<boolean>;
  linkOrUpdateEmailPassword: (newPassword: string) => Promise<{ ok: boolean; message: string }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mapFirebaseAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid administrator email or password. If you have not set a password yet, sign in with Google and set your password under Authorized Admins.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/requires-recent-login':
      return 'For security, please sign out and sign back in with Google before updating your password.';
    case 'auth/too-many-requests':
      return 'Too many failed sign-in attempts. Please wait a moment and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not yet enabled in Firebase Console. Open Firebase Console -> Authentication -> Sign-in method -> enable Email/Password, then try again.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before authentication completed.';
    case 'auth/popup-blocked':
      return 'Popup was blocked by your browser. Allow popups for this site and try again.';
    default:
      return error instanceof Error ? error.message : 'Unable to sign in. Please try again.';
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const manualLoginInProgressRef = useRef(false);

  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!active) return;

      if (!firebaseUser) {
        setUser(null);
        setIsAuthorizedAdmin(false);
        setAuthReady(true);
        return;
      }

      // Skip duplicate verification if loginWithGoogle/loginWithEmail is already handling this user
      if (manualLoginInProgressRef.current) {
        return;
      }

      try {
        const authorized = await verifyAndSyncAdminAccount(firebaseUser);
        if (!active) return;

        if (!authorized) {
          setIsAuthorizedAdmin(false);
          setUser(null);
          if (
            !firebaseUser.emailVerified &&
            firebaseUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
          ) {
            setAuthError(
              'Your administrator email is not verified yet. Check your inbox for the verification link, or sign in with Google once.',
            );
          } else {
            setAuthError(
              'Access denied. This account is not registered as an authorized MyRemote administrator.',
            );
          }
          await signOut(auth);
        } else {
          setUser(firebaseUser);
          setIsAuthorizedAdmin(true);
          setAuthError(null);
        }
      } catch (err) {
        if (!active) return;
        console.error('Admin verification failed:', err);
        setIsAuthorizedAdmin(false);
        setUser(null);
        setAuthError('Could not verify administrator permissions. Please try again.');
      } finally {
        if (active) setAuthReady(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const loginWithEmail = async (email: string, password: string): Promise<boolean> => {
    setAuthError(null);
    manualLoginInProgressRef.current = true;
    try {
      const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
      const authorized = await verifyAndSyncAdminAccount(credential.user);
      if (!authorized) {
        if (
          !credential.user.emailVerified &&
          credential.user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
        ) {
          await sendEmailVerification(credential.user).catch(() => {});
          await signOut(auth);
          setIsAuthorizedAdmin(false);
          setUser(null);
          setAuthError(
            'We sent a verification email to your administrator address. Click the link in that email (or sign in with Google once) to activate email/password login.',
          );
          return false;
        }
        await signOut(auth);
        setIsAuthorizedAdmin(false);
        setUser(null);
        setAuthError(
          'Access denied. Add this user UID to the Firestore admins collection to grant administrator access.',
        );
        return false;
      }
      setUser(credential.user);
      setIsAuthorizedAdmin(true);
      setAuthReady(true);
      return true;
    } catch (error) {
      setAuthError(mapFirebaseAuthError(error));
      return false;
    } finally {
      manualLoginInProgressRef.current = false;
    }
  };

  const loginWithGoogle = async (): Promise<boolean> => {
    setAuthError(null);
    manualLoginInProgressRef.current = true;
    try {
      const provider = new GoogleAuthProvider();
      const credential = await signInWithPopup(auth, provider);
      const authorized = await verifyAndSyncAdminAccount(credential.user);
      if (!authorized) {
        await signOut(auth);
        setIsAuthorizedAdmin(false);
        setUser(null);
        setAuthError(
          'Access denied. This Google account is not registered as an authorized administrator.',
        );
        return false;
      }
      setUser(credential.user);
      setIsAuthorizedAdmin(true);
      setAuthReady(true);
      return true;
    } catch (error) {
      setAuthError(mapFirebaseAuthError(error));
      return false;
    } finally {
      manualLoginInProgressRef.current = false;
    }
  };

  const linkOrUpdateEmailPassword = async (
    newPassword: string,
  ): Promise<{ ok: boolean; message: string }> => {
    const current = auth.currentUser;
    if (!current || !current.email) {
      return { ok: false, message: 'You must be signed in to set an administrator password.' };
    }
    if (newPassword.length < 6) {
      return { ok: false, message: 'Password must be at least 6 characters long.' };
    }

    const hasPasswordProvider = current.providerData.some((p) => p.providerId === 'password');
    try {
      if (hasPasswordProvider) {
        await updatePassword(current, newPassword);
        return {
          ok: true,
          message: `Password updated for ${current.email}. You can now sign in directly with Email & Password.`,
        };
      }
      const cred = EmailAuthProvider.credential(current.email, newPassword);
      await linkWithCredential(current, cred);
      setUser(auth.currentUser);
      return {
        ok: true,
        message: `Email & Password login is now enabled for ${current.email}.`,
      };
    } catch (error) {
      return { ok: false, message: mapFirebaseAuthError(error) };
    }
  };

  const logout = async (): Promise<void> => {
    setAuthError(null);
    await signOut(auth);
    setUser(null);
    setIsAuthorizedAdmin(false);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        isAuthorizedAdmin,
        authError,
        clearAuthError: () => setAuthError(null),
        loginWithEmail,
        loginWithGoogle,
        linkOrUpdateEmailPassword,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
