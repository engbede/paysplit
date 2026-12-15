import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRightIcon, PaySplitLogo, PaySplitMark, UiButton } from '../../components/DesignSystem';
import { ApiAlert, SessionExpiredBanner } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { adminService } from '../../services/adminService';
import { authService } from '../../services/authService';
import { LandingPage } from '../landing/LandingPage';

function EyeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}

function CloseModalIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function PaySplitDarkMark() {
  return <PaySplitMark size={38} />;
}

export function LoginModalContent({ navigate, onSuccess }) {
  const { loginCustomer, sessionExpiredReason, clearExpiredBanner } = useAuth();
  const searchParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const justVerified = searchParams?.get('verified') === '1';
  const verifiedChannel = searchParams?.get('channel') || 'email';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberDays, setRememberDays] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const idClean = email.trim();
      const me = await loginCustomer({ identifier: idClean, email: idClean, password });
      if (typeof window !== 'undefined' && me?.first_name) {
        localStorage.setItem('paysplit_last_first_name', me.first_name);
      }
      if (onSuccess) {
        onSuccess(me);
      } else {
        const contactTarget = me.email || me.phone || idClean;
        const rawRedirect = searchParams?.get('redirect') || '';
        const safeRedirect =
          rawRedirect.startsWith('/') && !rawRedirect.startsWith('//')
            ? rawRedirect
            : '/dashboard';
        navigate(
          me.email_verified
            ? safeRedirect
            : `/verify-email?email=${encodeURIComponent(contactTarget)}`
        );
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-modal-form-wrap">
      <SessionExpiredBanner message={sessionExpiredReason} onDismiss={clearExpiredBanner} />
      {justVerified && (
        <div className="alert alert-success" role="status">
          <span>
            {verifiedChannel === 'phone'
              ? 'Phone number verified! Please sign in to continue.'
              : 'Email verified! Please sign in to continue.'}
          </span>
        </div>
      )}
      <ApiAlert error={error} />

      <form onSubmit={handleSubmit} className="auth-modal-form">
        <div className="auth-modal-field">
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="text"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Enter your email"
          />
        </div>

        <div className="auth-modal-field">
          <label htmlFor="login-password">Password</label>
          <div className="password-input-wrap">
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••"
            />
            <button
              type="button"
              className="password-eye-btn auth-password-eye-btn"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
        </div>

        <div className="auth-modal-options">
          <label htmlFor="login-remember" className="auth-remember-label">
            <input
              id="login-remember"
              type="checkbox"
              checked={rememberDays}
              onChange={(e) => setRememberDays(e.target.checked)}
            />
            <span>Remember for 30 days</span>
          </label>

          <button
            type="button"
            className="auth-inline-blue-link"
            onClick={() => navigate('/forgot-password')}
          >
            Forgot password
          </button>
        </div>

        <button type="submit" className="auth-confirm-btn" disabled={loading}>
          {loading ? 'Signing in...' : 'Login'}
        </button>
      </form>

      <div className="auth-biometric-box">
        <button
          type="button"
          className="auth-biometric-btn"
          aria-label="Sign in with biometrics"
          title="Biometric quick sign-in"
          onClick={() => setError({ message: 'Enter your password once on this device to enable biometric sign-in.' })}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
            <path d="M9 10v.01M15 10v.01M9.5 15a3.5 3.5 0 0 0 5 0" />
          </svg>
        </button>
      </div>

      <p className="auth-switch-account-note">
        <span>
          {`Not ${
            (typeof window !== 'undefined' && localStorage.getItem('paysplit_last_first_name')) ||
            'Progress'
          }? `}
        </span>
        <button
          type="button"
          className="auth-inline-blue-link"
          onClick={() => {
            if (typeof window !== 'undefined') {
              localStorage.removeItem('paysplit_last_first_name');
            }
            setEmail('');
            setPassword('');
          }}
        >
          Switch Account
        </button>
      </p>

      <p className="auth-modal-signup-note">
        <span>Don&apos;t have an account? </span>
        <button
          type="button"
          className="auth-inline-blue-link auth-inline-underline"
          onClick={() => navigate('/register')}
        >
          Create One
        </button>
      </p>
    </div>
  );
}

const PASSWORD_RULES = [
  { id: 'len', label: 'At least 8 characters', test: (pw) => pw.length >= 8 },
  { id: 'upper', label: 'One uppercase letter (A-Z)', test: (pw) => /[A-Z]/.test(pw) },
  { id: 'lower', label: 'One lowercase letter (a-z)', test: (pw) => /[a-z]/.test(pw) },
  { id: 'num', label: 'One number (0-9)', test: (pw) => /\d/.test(pw) },
  { id: 'sym', label: 'One special symbol (!@#$...)', test: (pw) => /[^A-Za-z0-9\s]/.test(pw) },
];

export function SignupModalContent({ onRegistered, onSwitchLogin }) {
  const [form, setForm] = useState({
    first_name: '',
    last_name: '',
    email: '',
    password: '',
    confirm_password: '',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [fieldError, setFieldError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setFieldError('');
    const failedRule = PASSWORD_RULES.find((r) => !r.test(form.password));
    if (failedRule) {
      setFieldError(`Password requirement missing: ${failedRule.label}.`);
      return;
    }
    if (form.password !== form.confirm_password) {
      setFieldError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const contactClean = form.email.trim();
      const regRes = await authService.register({
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        identifier: contactClean,
        password: form.password,
        confirm_password: form.confirm_password,
      });
      onRegistered(regRes?.identifier || contactClean, form.first_name.trim(), regRes);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-modal-form-wrap">
      <ApiAlert error={error} />

      <form onSubmit={handleSubmit} className="auth-modal-form">
        <div className="auth-modal-name-grid">
          <div className="auth-modal-field">
            <label htmlFor="reg-first">First Name</label>
            <input
              id="reg-first"
              required
              placeholder="e.g John"
              value={form.first_name}
              onChange={(e) => setForm({ ...form, first_name: e.target.value })}
            />
          </div>
          <div className="auth-modal-field">
            <label htmlFor="reg-last">Last Name</label>
            <input
              id="reg-last"
              required
              placeholder="e.g John"
              value={form.last_name}
              onChange={(e) => setForm({ ...form, last_name: e.target.value })}
            />
          </div>
        </div>

        <div className="auth-modal-field">
          <label htmlFor="reg-email">Email Address</label>
          <input
            id="reg-email"
            type="text"
            autoComplete="username"
            required
            placeholder="e.g John@gmail.com"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </div>

        <div className="auth-modal-field">
          <label htmlFor="reg-password">Password</label>
          <div className="password-input-wrap">
            <input
              id="reg-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              minLength={8}
              required
              placeholder="e.g. PaySplit@2026 (8+ chars, A-Z, a-z, 0-9, symbol)"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
            <button
              type="button"
              className="password-eye-btn auth-password-eye-btn"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
          <ul
            aria-label="Password strength requirements"
            style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'grid', gap: '4px', fontSize: '12px' }}
          >
            {PASSWORD_RULES.map((rule) => {
              const passed = rule.test(form.password);
              return (
                <li
                  key={rule.id}
                  style={{ color: passed ? '#15803d' : '#64748b', display: 'flex', alignItems: 'center', gap: '6px' }}
                >
                  <span aria-hidden="true">{passed ? '✓' : '○'}</span>
                  <span>{rule.label}</span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="auth-modal-field">
          <label htmlFor="reg-confirm">Confirm Password</label>
          <div className="password-input-wrap">
            <input
              id="reg-confirm"
              type={showConfirmPassword ? 'text' : 'password'}
              autoComplete="new-password"
              minLength={8}
              required
              placeholder="Re-enter password"
              value={form.confirm_password}
              onChange={(e) => setForm({ ...form, confirm_password: e.target.value })}
            />
            <button
              type="button"
              className="password-eye-btn auth-password-eye-btn"
              aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
              onClick={() => setShowConfirmPassword((prev) => !prev)}
            >
              {showConfirmPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
          {fieldError && <div className="field-error">{fieldError}</div>}
        </div>

        <button type="submit" className="auth-confirm-btn" disabled={loading}>
          {loading ? 'Creating account...' : 'Sign Up'}
        </button>
      </form>

      <p className="auth-modal-signup-note">
        <span>Already have an account? </span>
        <button
          type="button"
          className="auth-inline-blue-link auth-inline-underline"
          onClick={onSwitchLogin}
        >
          Sign in
        </button>
      </p>
    </div>
  );
}

export function EmailOtpModalContent({
  initialEmail = '',
  initialCooldown = 0,
  initialSandboxOtp = '',
  onVerified,
  onEmailChange,
}) {
  const { user, loadUser } = useAuth();
  const queryEmail =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('email') || '' : '';
  const resolvedInitialEmail = initialEmail || queryEmail || user?.email || '';
  const [digits, setDigits] = useState(['', '', '', '', '', '']);
  const [targetEmail, setTargetEmail] = useState(resolvedInitialEmail);
  const [cooldown, setCooldown] = useState(initialCooldown);
  const [sandboxOtp, setSandboxOtp] = useState(initialSandboxOtp);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(null);
  const boxRefs = useRef([]);
  const submittingRef = useRef(false);
  const redirectTimerRef = useRef(null);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
    };
  }, []);

  const submitOtp = useCallback(
    async (otpCode) => {
      if (submittingRef.current) return;
      const contactClean = targetEmail.trim();
      if (!contactClean) {
        setError({ message: 'Please enter the email or phone number you registered with.' });
        return;
      }
      if (!/^\d{6}$/.test(otpCode)) {
        setError({ message: 'Enter all 6 numeric digits from your verification message.' });
        return;
      }
      submittingRef.current = true;
      setError(null);
      setMessage('');
      setLoading(true);
      try {
        await authService.verifyEmail({ email: contactClean, otp: otpCode });
        setMessage('Account verified! Redirecting to login...');
        if (user) {
          try {
            await loadUser();
          } catch {
            // keep redirect flow uninterrupted
          }
        }
        redirectTimerRef.current = setTimeout(() => {
          if (onVerified) onVerified();
        }, 1100);
      } catch (err) {
        setError(err);
      } finally {
        submittingRef.current = false;
        setLoading(false);
      }
    },
    [loadUser, onVerified, targetEmail, user]
  );

  const handleDigitChange = (idx, val) => {
    const clean = val.replace(/\D/g, '').slice(-1);
    const next = [...digits];
    next[idx] = clean;
    setDigits(next);
    if (clean && idx < 5) {
      boxRefs.current[idx + 1]?.focus();
    }
    if (clean && next.every((d) => /^\d$/.test(d)) && targetEmail.trim()) {
      submitOtp(next.join(''));
    }
  };

  const handleDigitKeyDown = (idx, e) => {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      boxRefs.current[idx - 1]?.focus();
    }
  };

  const handlePaste = (e) => {
    const pastedDigits = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pastedDigits) return;
    e.preventDefault();
    const chars = pastedDigits.split('');
    const next = [0, 1, 2, 3, 4, 5].map((i) => chars[i] || '');
    setDigits(next);
    const focusIdx = Math.min(5, Math.max(0, chars.length - 1));
    boxRefs.current[focusIdx]?.focus();
    if (chars.length === 6 && targetEmail.trim()) {
      submitOtp(next.join(''));
    }
  };

  const handleVerify = async (e) => {
    e.preventDefault();
    await submitOtp(digits.join(''));
  };

  const handleResend = async () => {
    if (cooldown > 0 || loading) return;
    const emailClean = targetEmail.trim();
    if (!emailClean) {
      setError({ message: 'Enter your email address above before requesting a new code.' });
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const resendRes = await authService.resendVerification(emailClean);
      setCooldown(60);
      if (resendRes?.sandbox_otp) setSandboxOtp(resendRes.sandbox_otp);
      setMessage(`A fresh 6-digit verification code was sent to ${emailClean}.`);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-modal-form-wrap">
      <ApiAlert error={error} />
      {sandboxOtp && (
        <div className="alert alert-success" role="status">
          <span>Sandbox SMS OTP code: <strong>{sandboxOtp}</strong></span>
        </div>
      )}
      {message && (
        <div className="alert alert-success" role="status">
          <span>{message}</span>
        </div>
      )}

      <form onSubmit={handleVerify} className="auth-modal-form">
        {!resolvedInitialEmail && (
          <div className="auth-modal-field">
            <label htmlFor="verify-email-input">Email or phone number</label>
            <input
              id="verify-email-input"
              type="text"
              required
              placeholder="Enter your email/phone number"
              value={targetEmail}
              onChange={(e) => {
                setTargetEmail(e.target.value);
                if (onEmailChange) onEmailChange(e.target.value);
              }}
            />
          </div>
        )}

        <div className="otp-grid auth-otp-grid" onPaste={handlePaste}>
          {digits.map((d, idx) => (
            <input
              key={idx}
              ref={(el) => {
                boxRefs.current[idx] = el;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete={idx === 0 ? 'one-time-code' : 'off'}
              maxLength={1}
              aria-label={`Verification digit ${idx + 1}`}
              className="otp-box"
              value={d}
              onChange={(e) => handleDigitChange(idx, e.target.value)}
              onKeyDown={(e) => handleDigitKeyDown(idx, e)}
            />
          ))}
        </div>

        <p className="auth-otp-resend-note">
          <span>Didn&apos;t get a code? </span>
          <button
            type="button"
            className="auth-otp-resend-link"
            onClick={handleResend}
            disabled={loading || cooldown > 0}
          >
            {cooldown > 0 ? `Click to resend (${cooldown}s)` : 'Click to resend.'}
          </button>
        </p>

        <button
          type="submit"
          className="auth-confirm-btn"
          disabled={loading}
        >
          {loading ? 'Verifying...' : 'Verify Email'}
        </button>
      </form>
    </div>
  );
}

function WelcomeCheckIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function StepStarIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2.5l2.85 5.77 6.37.93-4.61 4.49 1.09 6.35L12 17.04l-5.7 3 1.09-6.35-4.61-4.49 6.37-.93L12 2.5z" />
    </svg>
  );
}

export function WelcomeOnboardingContent({
  firstName = '',
  titleId = 'welcome-modal-title',
  onDashboard,
  onContinueKyc,
}) {
  return (
    <div className="auth-welcome-wrap">
      <div className="auth-welcome-hero">
        <div className="auth-welcome-sunburst" aria-hidden="true" />
        <div className="auth-welcome-badge" aria-hidden="true">
          <WelcomeCheckIcon />
        </div>
      </div>

      <h1 id={titleId} className="auth-welcome-title">
        {firstName ? `Welcome to PaySplit, ${firstName}` : 'Welcome to PaySplit'}
      </h1>
      <p className="auth-welcome-subtitle">
        Your account has been created successfully. Let&apos;s personalise your profile and set up your salary partitions in under 3 minutes.
      </p>

      <div className="auth-welcome-steps">
        <div className="auth-welcome-step-card">
          <span className="auth-step-pill">
            <StepStarIcon />
            <span>Step 1</span>
          </span>
          <div className="auth-step-title">Profile &amp; Identity Verification</div>
          <div className="auth-step-subtext">Biometric liveness</div>
        </div>

        <div className="auth-welcome-step-card">
          <span className="auth-step-pill">
            <StepStarIcon />
            <span>Step 2</span>
          </span>
          <div className="auth-step-title">Setup Checklist</div>
          <div className="auth-step-subtext">Income, vaults &amp; rules</div>
        </div>
      </div>

      <div className="auth-welcome-actions">
        <button
          type="button"
          className="auth-welcome-secondary-btn"
          onClick={onDashboard}
        >
          Go to Dashboard
        </button>
        <button
          type="button"
          className="auth-confirm-btn auth-welcome-primary-btn"
          onClick={onContinueKyc}
        >
          Continue to KYC
        </button>
      </div>
    </div>
  );
}

function AuthModalShell({
  titleId,
  title,
  subtitle,
  onClose,
  topSlot = null,
  cardClassName = '',
  hideHeader = false,
  children,
}) {
  return (
    <div className="auth-login-stage">
      <div className="auth-login-backdrop-landing" aria-hidden="true">
        <LandingPage navigate={() => {}} isBackdrop />
      </div>
      <div className="auth-login-scrim" aria-hidden="true" />
      <div
        className={`auth-login-card ${cardClassName} fade-in`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        {topSlot}
        {!hideHeader && (
          <>
            <button
              type="button"
              className="auth-modal-close"
              aria-label="Close modal"
              onClick={onClose}
            >
              <CloseModalIcon />
            </button>

            <div className="auth-modal-header">
              <PaySplitDarkMark />
              <h1 id={titleId} className="auth-modal-title">
                {title}
              </h1>
              {subtitle && <p className="auth-modal-subtitle">{subtitle}</p>}
            </div>
          </>
        )}

        {children}
      </div>
    </div>
  );
}

export function LoginPage({ navigate }) {
  return (
    <AuthModalShell
      titleId="login-modal-title"
      title="Welcome back!"
      subtitle="Enter your details, to log in to your account"
      onClose={() => navigate('/')}
      topSlot={
        <div className="auth-mobile-topbar right-only">
          <span>
            Don&apos;t have an account?{' '}
            <button
              type="button"
              className="auth-inline-blue-link"
              onClick={() => navigate('/register')}
            >
              Sign Up
            </button>
          </span>
        </div>
      }
    >
      <LoginModalContent navigate={navigate} />
    </AuthModalShell>
  );
}

export function RegisterPage({ navigate }) {
  const [step, setStep] = useState('signup'); // 'signup' | 'otp' | 'welcome'
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [regChannel, setRegChannel] = useState('email');
  const [sandboxOtp, setSandboxOtp] = useState('');

  const isPhone = regChannel === 'phone';
  const title =
    step === 'signup'
      ? 'Create Account'
      : isPhone
        ? 'Please check your phone'
        : 'Check Your Email';
  const subtitle =
    step === 'signup'
      ? 'Enter your details, to create your account'
      : (
          <>
            We have sent 6 digits code to{' '}
            <span className="auth-inline-blue-link">
              {email || (isPhone ? 'your phone' : 'your email')}
            </span>
          </>
        );

  const handleBack = () => {
    if (step === 'otp') {
      setStep('signup');
    } else {
      navigate('/login');
    }
  };

  return (
    <AuthModalShell
      titleId="register-modal-title"
      title={title}
      subtitle={subtitle}
      hideHeader={step === 'welcome'}
      cardClassName={step === 'welcome' ? 'auth-welcome-card-shell' : ''}
      onClose={() => navigate('/')}
      topSlot={
        step !== 'welcome' ? (
          <div className="auth-mobile-topbar">
            <button
              type="button"
              className="auth-mobile-back-btn"
              aria-label="Go back"
              onClick={handleBack}
            >
              &larr;
            </button>
            {step === 'signup' && (
              <span>
                Already have an account?{' '}
                <button
                  type="button"
                  className="auth-inline-blue-link"
                  onClick={() => navigate('/login')}
                >
                  Login
                </button>
              </span>
            )}
          </div>
        ) : null
      }
    >
      {step === 'signup' && (
        <SignupModalContent
          onRegistered={(regIdentifier, regFirstName, regRes) => {
            setEmail(regIdentifier);
            setFirstName(regFirstName || '');
            if (typeof window !== 'undefined' && regFirstName) {
              localStorage.setItem('paysplit_last_first_name', regFirstName);
            }
            setRegChannel(regRes?.channel || (regIdentifier.includes('@') ? 'email' : 'phone'));
            setSandboxOtp(regRes?.sandbox_otp || '');
            setStep('otp');
          }}
          onSwitchLogin={() => navigate('/login')}
        />
      )}

      {step === 'otp' && (
        <EmailOtpModalContent
          initialEmail={email}
          initialCooldown={60}
          initialSandboxOtp={sandboxOtp}
          onVerified={() => setStep('welcome')}
        />
      )}

      {step === 'welcome' && (
        <WelcomeOnboardingContent
          firstName={firstName}
          titleId="register-welcome-title"
          onDashboard={() => navigate('/login?verified=1')}
          onContinueKyc={() => navigate('/login?verified=1&redirect=%2Fonboarding%2Fkyc')}
        />
      )}
    </AuthModalShell>
  );
}

export function VerifyEmailPage({ navigate }) {
  const { user } = useAuth();
  const queryEmail =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('email') || '' : '';
  const [displayEmail, setDisplayEmail] = useState(queryEmail || user?.email || user?.phone || '');
  const isPhoneTarget = Boolean(displayEmail && !displayEmail.includes('@'));

  return (
    <AuthModalShell
      titleId="verify-modal-title"
      title={isPhoneTarget ? 'Please check your phone' : 'Please check your email'}
      subtitle={`We sent a 6-digit verification code to ${displayEmail || (isPhoneTarget ? 'your phone' : 'your email')}`}
      onClose={() => navigate('/')}
    >
      <EmailOtpModalContent
        initialEmail={displayEmail}
        onEmailChange={(val) => setDisplayEmail(val)}
        onVerified={() => navigate(isPhoneTarget ? '/login?verified=1&channel=phone' : '/login?verified=1')}
      />
    </AuthModalShell>
  );
}

export function ForgotPasswordPage({ navigate }) {
  const initialToken =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('token') || '' : '';
  const [step, setStep] = useState(initialToken ? 'reset' : 'request'); // 'request' | 'otp' | 'reset'
  const [email, setEmail] = useState('');
  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState(null);
  const otpRefs = useRef([]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setInterval(() => setCooldown((c) => (c > 0 ? c - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const handleRequest = async (e) => {
    e.preventDefault();
    setError(null);
    setStatusMsg('');
    setLoading(true);
    try {
      const res = await authService.forgotPassword(email.trim());
      if (res?.reset_token) {
        setToken(res.reset_token);
      }
      setCooldown(60);
      setStep('otp');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleOtpChange = (idx, val) => {
    const clean = val.replace(/\D/g, '').slice(-1);
    const next = [...otpDigits];
    next[idx] = clean;
    setOtpDigits(next);
    if (clean && idx < 5) {
      otpRefs.current[idx + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (idx, e) => {
    if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
      otpRefs.current[idx - 1]?.focus();
    }
  };

  const handleOtpPaste = (e) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    e.preventDefault();
    const chars = pasted.split('');
    setOtpDigits([0, 1, 2, 3, 4, 5].map((i) => chars[i] || ''));
    otpRefs.current[Math.min(5, Math.max(0, chars.length - 1))]?.focus();
  };

  const handleVerifyCode = (e) => {
    e.preventDefault();
    setError(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError({ message: 'Please enter the 6-digit code sent to your email.' });
      return;
    }
    if (!token) {
      setToken(code);
    }
    setStep('reset');
  };

  const handleResendCode = async () => {
    if (cooldown > 0 || loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await authService.forgotPassword(email.trim());
      if (res?.reset_token) setToken(res.reset_token);
      setCooldown(60);
      setStatusMsg(`A new 6-digit code was sent to ${email.trim()}.`);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError({ message: 'New passwords do not match.' });
      return;
    }
    setLoading(true);
    try {
      await authService.resetPassword({
        token: (token || otpDigits.join('')).trim(),
        new_password: newPassword,
        confirm_password: confirmPassword,
      });
      navigate('/login');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleBack = () => {
    setError(null);
    setStatusMsg('');
    if (step === 'reset') {
      setStep('otp');
    } else if (step === 'otp') {
      setStep('request');
    } else {
      navigate('/login');
    }
  };

  const title =
    step === 'request'
      ? 'Forgot Password'
      : step === 'otp'
        ? 'Check Your Email'
        : 'Reset Password';

  const subtitle =
    step === 'request'
      ? 'Enter your registered email to reset password'
      : step === 'otp'
        ? (
            <>
              We have sent 6 digits code to{' '}
              <span className="auth-inline-blue-link">{email || 'your email'}</span>
            </>
          )
        : 'Kindly Enter your new Password';

  return (
    <AuthModalShell
      titleId="forgot-modal-title"
      title={title}
      subtitle={subtitle}
      onClose={() => navigate('/login')}
      topSlot={
        <div className="auth-mobile-topbar">
          <button
            type="button"
            className="auth-mobile-back-btn"
            aria-label="Go back"
            onClick={handleBack}
          >
            &larr;
          </button>
        </div>
      }
    >
      <div className="auth-modal-form-wrap">
        <ApiAlert error={error} />
        {statusMsg && (
          <div className="alert alert-success" role="status">
            <span>{statusMsg}</span>
          </div>
        )}

        {step === 'request' && (
          <form onSubmit={handleRequest} className="auth-modal-form">
            <div className="auth-modal-field">
              <label htmlFor="fp-email">Email</label>
              <input
                id="fp-email"
                type="email"
                autoComplete="email"
                required
                placeholder="Enter your email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <button type="submit" className="auth-confirm-btn" disabled={loading}>
              {loading ? 'Sending code...' : 'Continue'}
            </button>
          </form>
        )}

        {step === 'otp' && (
          <form onSubmit={handleVerifyCode} className="auth-modal-form">
            <div className="otp-grid auth-otp-grid" onPaste={handleOtpPaste}>
              {otpDigits.map((d, idx) => (
                <input
                  key={idx}
                  ref={(el) => {
                    otpRefs.current[idx] = el;
                  }}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                  maxLength={1}
                  aria-label={`Reset code digit ${idx + 1}`}
                  className="otp-box"
                  value={d}
                  onChange={(e) => handleOtpChange(idx, e.target.value)}
                  onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                />
              ))}
            </div>

            <p className="auth-otp-resend-note">
              <span>Didn&apos;t get a code? </span>
              <button
                type="button"
                className="auth-otp-resend-link"
                onClick={handleResendCode}
                disabled={loading || cooldown > 0}
              >
                {cooldown > 0 ? `Click to resend (${cooldown}s)` : 'Click to resend.'}
              </button>
            </p>

            <button type="submit" className="auth-confirm-btn" disabled={loading}>
              Verify Email
            </button>
          </form>
        )}

        {step === 'reset' && (
          <form onSubmit={handleReset} className="auth-modal-form">
            <div className="auth-modal-field">
              <label htmlFor="rp-new">Password</label>
              <div className="password-input-wrap">
                <input
                  id="rp-new"
                  type={showNewPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={8}
                  required
                  placeholder="Enter new password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-eye-btn auth-password-eye-btn"
                  aria-label={showNewPw ? 'Hide password' : 'Show password'}
                  onClick={() => setShowNewPw((prev) => !prev)}
                >
                  {showNewPw ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>

            <div className="auth-modal-field">
              <label htmlFor="rp-confirm">Confirm Password</label>
              <div className="password-input-wrap">
                <input
                  id="rp-confirm"
                  type={showConfirmPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={8}
                  required
                  placeholder="Confirm new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-eye-btn auth-password-eye-btn"
                  aria-label={showConfirmPw ? 'Hide confirm password' : 'Show confirm password'}
                  onClick={() => setShowConfirmPw((prev) => !prev)}
                >
                  {showConfirmPw ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>

            <button type="submit" className="auth-confirm-btn" disabled={loading}>
              {loading ? 'Resetting...' : 'Continue'}
            </button>
          </form>
        )}
      </div>
    </AuthModalShell>
  );
}
export function AdminLoginPage({ navigate }) {
  const { loginAdmin, sessionExpiredReason, clearExpiredBanner } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberDays, setRememberDays] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await loginAdmin({ email: email.trim(), password, remember_me: rememberDays });
      navigate('/admin/overview');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="ps-admin-login-shell fade-in">
      <header className="ps-admin-login-header">
        <PaySplitLogo />
      </header>

      <main className="ps-admin-login-main">
        <div className="ps-admin-login-box">
          <div className="ps-admin-login-head">
            <h1>Welcome back!</h1>
            <p>Please enter your details, to log in to your account</p>
          </div>

          <SessionExpiredBanner message={sessionExpiredReason} onDismiss={clearExpiredBanner} />
          <ApiAlert error={error} />

          <form onSubmit={handleSubmit} className="ps-admin-login-form">
            <div className="kyc-field">
              <label htmlFor="admin-email">Email</label>
              <input
                id="admin-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your email"
              />
            </div>

            <div className="kyc-field">
              <label htmlFor="admin-password">Password</label>
              <div className="password-input-wrap">
                <input
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="*******"
                />
                <button
                  type="button"
                  className="password-eye-btn"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? (
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path
                        d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10.4 10.4 0 0 1 12 5c5 0 9.3 3.1 11 7.5a11.7 11.7 0 0 1-4.2 5.2M6.5 6.5A11.8 11.8 0 0 0 1 12.5C2.7 16.9 7 20 12 20c1.9 0 3.7-.5 5.3-1.3"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : (
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path
                        d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12Z"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.7" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            <div className="ps-admin-login-meta">
              <label htmlFor="admin-remember" className="ps-admin-remember-label">
                <input
                  id="admin-remember"
                  type="checkbox"
                  checked={rememberDays}
                  onChange={(e) => setRememberDays(e.target.checked)}
                />
                <span>Remember for 30 days</span>
              </label>

              <button
                type="button"
                className="ps-admin-forgot-link"
                onClick={() => navigate('/admin/forgot-password')}
              >
                Forgot password
              </button>
            </div>

            <div className="ps-admin-login-divider" />

            <button type="submit" className="ps-admin-confirm-btn" disabled={loading}>
              {loading ? 'Signing in...' : 'Confirm'}
            </button>
          </form>
        </div>
      </main>

      <footer className="ps-admin-login-footer">
        <div className="ps-admin-footer-left">
          <strong>Paysplit 2026</strong>
          <a href="#terms" onClick={(e) => e.preventDefault()}>
            Terms of Use
          </a>
          <a href="#privacy" onClick={(e) => e.preventDefault()}>
            Privacy Policy
          </a>
        </div>

        <div className="ps-admin-footer-right">
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.4" />
            <ellipse cx="10" cy="10" rx="3.4" ry="7.5" stroke="currentColor" strokeWidth="1.4" />
            <path d="M2.8 10h14.4" stroke="currentColor" strokeWidth="1.4" />
          </svg>
          <strong>English</strong>
          <span className="ps-admin-region">United States</span>
        </div>
      </footer>
    </div>
  );
}

export function AdminForgotPasswordPage({ navigate }) {
  const initialToken =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('token') || '' : '';
  const [email, setEmail] = useState('');
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState(null);

  const handleRequest = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await adminService.forgotPassword(email.trim());
      setStatusMsg('If an admin account matches that email, a reset link was dispatched.');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError({ message: 'New passwords do not match.' });
      return;
    }
    setLoading(true);
    try {
      await adminService.resetPassword({
        token: token.trim(),
        new_password: newPassword,
        confirm_password: confirmPassword,
      });
      setStatusMsg('Admin password updated cleanly. Sign in with your new password.');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="admin-auth-page fade-in">
      <header>
        <PaySplitLogo />
      </header>

      <main className="admin-auth-box stack-md">
        <div className="stack-xs">
          <h1>Admin Password Recovery</h1>
          <p className="muted text-sm">Reset tokens are scoped strictly to the Admin portal (`ADMIN`).</p>
        </div>

        <ApiAlert error={error} />
        {statusMsg && (
          <div className="alert alert-success" role="status">
            <span>{statusMsg}</span>
          </div>
        )}

        <form onSubmit={handleRequest} className="stack-sm">
          <div>
            <label htmlFor="adm-fp-email">Admin email</label>
            <input id="adm-fp-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <UiButton type="submit" variant="outline" disabled={loading}>
            Send Admin Reset Link
          </UiButton>
        </form>

        <form onSubmit={handleReset} className="stack-sm">
          <div>
            <label htmlFor="adm-rp-token">Reset token</label>
            <input id="adm-rp-token" required value={token} onChange={(e) => setToken(e.target.value)} />
          </div>
          <div>
            <label htmlFor="adm-rp-new">New password</label>
            <input
              id="adm-rp-new"
              type="password"
              minLength={8}
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="adm-rp-confirm">Confirm new password</label>
            <input
              id="adm-rp-confirm"
              type="password"
              minLength={8}
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>
          <UiButton type="submit" variant="primary" size="lg" disabled={loading}>
            Confirm Password Reset
          </UiButton>
        </form>

        <UiButton variant="textlink" size="sm" onClick={() => navigate('/admin/login')}>
          Back to Admin Login
        </UiButton>
      </main>

      <footer className="admin-auth-footer">
        Paysplit 2026
      </footer>
    </div>
  );
}
