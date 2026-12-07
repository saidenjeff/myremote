import { AlertCircle, ArrowLeft, Eye, EyeOff, Lock } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MyRemoteLogo } from '../components/MyRemoteLogo';
import { useAuth } from '../contexts/AuthContext';

export function AdminLoginPage() {
  const { user, authReady, isAuthorizedAdmin, authError, clearAuthError, loginWithEmail, loginWithGoogle } =
    useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);

  useEffect(() => {
    if (authReady && user && isAuthorizedAdmin) {
      navigate('/admin', { replace: true });
    }
  }, [authReady, user, isAuthorizedAdmin, navigate]);

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setSubmitting(true);
    const ok = await loginWithEmail(email, password);
    setSubmitting(false);
    if (ok) {
      navigate('/admin', { replace: true });
    }
  };

  const handleGoogleLogin = async () => {
    setGoogleSubmitting(true);
    const ok = await loginWithGoogle();
    setGoogleSubmitting(false);
    if (ok) {
      navigate('/admin', { replace: true });
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <Link to="/">
            <MyRemoteLogo />
          </Link>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            Customer Screen Share
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-8">
          <div className="mb-7">
            <div className="w-10 h-10 rounded-xl bg-[#0F172A] text-white flex items-center justify-center mb-4">
              <Lock className="w-5 h-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
              Administrator Sign In
            </h1>
            <p className="text-sm text-slate-600 mt-1.5">
              Sign in with an authorized administrator account to view and manage live customer
              screen-sharing sessions.
            </p>
          </div>

          {authError && (
            <div
              role="alert"
              className="mb-6 flex items-start gap-2.5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-900"
            >
              <AlertCircle className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleEmailSubmit} className="space-y-4">
            <div>
              <label htmlFor="admin-email" className="block text-sm font-medium text-[#0F172A] mb-1.5">
                Administrator Email
              </label>
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  if (authError) clearAuthError();
                  setEmail(e.target.value);
                }}
                placeholder="admin@company.com"
                disabled={submitting || googleSubmitting}
                className="w-full h-11 px-3.5 text-sm text-[#0F172A] bg-white border border-slate-300 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="admin-password"
                className="block text-sm font-medium text-[#0F172A] mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    if (authError) clearAuthError();
                    setPassword(e.target.value);
                  }}
                  placeholder="Enter your password"
                  disabled={submitting || googleSubmitting}
                  className="w-full h-11 pl-3.5 pr-11 text-sm text-[#0F172A] bg-white border border-slate-300 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || googleSubmitting || !email.trim() || !password}
              className="w-full h-11 px-4 text-sm font-semibold text-white bg-[#0F172A] rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              {submitting ? 'Signing in…' : 'Sign In with Email'}
            </button>
          </form>

          <div className="my-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-200" />
            <span className="text-xs text-slate-400">or</span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>

          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={submitting || googleSubmitting}
            className="w-full h-11 px-4 inline-flex items-center justify-center gap-2.5 text-sm font-medium text-[#0F172A] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
          >
            <svg viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
              />
              <path
                fill="#34A853"
                d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
              />
              <path
                fill="#EA4335"
                d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
              />
            </svg>
            {googleSubmitting ? 'Authenticating…' : 'Sign In with Google'}
          </button>

          <p className="mt-6 text-xs text-slate-500 leading-relaxed">
            Access is restricted to verified administrators registered in Firebase Authentication
            and the Firestore <code className="font-mono text-[11px]">admins</code> collection.
          </p>
        </div>
      </main>
    </div>
  );
}
