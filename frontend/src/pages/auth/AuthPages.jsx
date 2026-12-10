import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRightIcon, PaySplitLogo, UiButton } from '../../components/DesignSystem';
import { PasswordStrengthChecklist } from '../../components/PasswordStrengthChecklist';
import { ApiAlert, SessionExpiredBanner } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { adminService } from '../../services/adminService';
import { authService } from '../../services/authService';
import { evaluatePasswordStrength, getPasswordPolicyError } from '../../utils/passwordPolicy';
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
  return (
    <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <path
        d="M12.2 3h11.6L33 12.2v11.6L23.8 33H12.2L3 23.8V12.2L12.2 3Z"
        fill="#0B0F19"
      />
      <path d="M9.5 26.5 26.5 9.5" stroke="#FFFFFF" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function LoginModalContent({ navigate, onSuccess }) {
  const { loginCustomer, sessionExpiredReason, clearExpiredBanner } = useAuth();
  const justVerified =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('verified') === '1';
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
      const me = await loginCustomer({ email: email.trim(), password });
      if (onSuccess) {
        onSuccess(me);
      } else {
        navigate(
          me.email_verified
            ? '/dashboard'
            : `/verify-email?email=${encodeURIComponent(me.email || email.trim())}`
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
          <span>Email verified! Please sign in to continue.</span>
        </div>
      )}
      <ApiAlert error={error} />

      <form onSubmit={handleSubmit} className="auth-modal-form">
        <div className="auth-modal-field">
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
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
          {loading ? 'Signing in...' : 'Confirm'}
        </button>
      </form>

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
  const { allPassed: isPasswordStrong } = evaluatePasswordStrength(form.password);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setFieldError('');
    if (!isPasswordStrong) {
      setFieldError(getPasswordPolicyError(form.password));
      return;
    }
    if (form.password !== form.confirm_password) {
      setFieldError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const emailClean = form.email.trim();
      await authService.register({ ...form, email: emailClean });
      onRegistered(emailClean, form.first_name.trim());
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
              placeholder="Enter first name"
              value={form.first_name}
              onChange={(e) => setForm({ ...form, first_name: e.target.value })}
            />
          </div>
          <div className="auth-modal-field">
            <label htmlFor="reg-last">Last Name</label>
            <input
              id="reg-last"
              required
              placeholder="Enter last name"
              value={form.last_name}
              onChange={(e) => setForm({ ...form, last_name: e.target.value })}
            />
          </div>
        </div>

        <div className="auth-modal-field">
          <label htmlFor="reg-email">Email</label>
          <input
            id="reg-email"
            type="email"
            autoComplete="email"
            required
            placeholder="Enter your email"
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
              aria-describedby="reg-password-checklist"
              placeholder="Min 8 characters"
              value={form.password}
              onChange={(e) => {
                setFieldError('');
                setForm({ ...form, password: e.target.value });
              }}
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
          <PasswordStrengthChecklist id="reg-password-checklist" password={form.password} />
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
              onChange={(e) => {
                setFieldError('');
                setForm({ ...form, confirm_password: e.target.value });
              }}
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

        <button type="submit" className="auth-confirm-btn" disabled={loading || !isPasswordStrong}>
          {loading ? 'Creating account...' : 'Confirm'}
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
      const emailClean = targetEmail.trim().toLowerCase();
      if (!emailClean) {
        setError({ message: 'Please enter the email address you registered with.' });
        return;
      }
      if (!/^\d{6}$/.test(otpCode)) {
        setError({ message: 'Enter all 6 numeric digits from your verification email.' });
        return;
      }
      submittingRef.current = true;
      setError(null);
      setMessage('');
      setLoading(true);
      try {
        await authService.verifyEmail({ email: emailClean, otp: otpCode });
        setMessage('Email verified! Redirecting to login...');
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
      await authService.resendVerification(emailClean);
      setCooldown(60);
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
      {message && (
        <div className="alert alert-success" role="status">
          <span>{message}</span>
        </div>
      )}

      <form onSubmit={handleVerify} className="auth-modal-form">
        {!resolvedInitialEmail && (
          <div className="auth-modal-field">
            <label htmlFor="verify-email-input">Email</label>
            <input
              id="verify-email-input"
              type="email"
              required
              placeholder="Enter your email"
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
            {cooldown > 0 ? `Resend code (${cooldown}s)` : 'Resend code'}
          </button>
        </p>

        <button
          type="submit"
          className="auth-confirm-btn auth-confirm-btn-inline"
          disabled={loading}
        >
          <span>{loading ? 'Verifying...' : 'Verify Email'}</span>
          {!loading && <ArrowRightIcon />}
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
        Your account and security credentials are confirmed. Let&apos;s personalise your profile and set up your salary partitions in under 3 minutes.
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
      subtitle="Please enter your details, to log in to your account"
      onClose={() => navigate('/')}
    >
      <LoginModalContent navigate={navigate} />
    </AuthModalShell>
  );
}

export function RegisterPage({ navigate }) {
  const [step, setStep] = useState('signup'); // 'signup' | 'otp'
  const [email, setEmail] = useState('');

  const title = step === 'signup' ? 'Create an account' : 'Please check your email';
  const subtitle =
    step === 'signup'
      ? 'Enter your details to create your account'
      : `We sent a 6-digit verification code to ${email || 'your email'}`;

  return (
    <AuthModalShell
      titleId="register-modal-title"
      title={title}
      subtitle={subtitle}
      onClose={() => navigate('/')}
    >
      {step === 'signup' ? (
        <SignupModalContent
          onRegistered={(regEmail) => {
            setEmail(regEmail);
            setStep('otp');
          }}
          onSwitchLogin={() => navigate('/login')}
        />
      ) : (
        <EmailOtpModalContent
          initialEmail={email}
          initialCooldown={60}
          onVerified={() => navigate('/login?verified=1')}
        />
      )}
    </AuthModalShell>
  );
}

export function VerifyEmailPage({ navigate }) {
  const { user } = useAuth();
  const queryEmail =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('email') || '' : '';
  const [displayEmail, setDisplayEmail] = useState(queryEmail || user?.email || '');

  return (
    <AuthModalShell
      titleId="verify-modal-title"
      title="Please check your email"
      subtitle={`We sent a 6-digit verification code to ${displayEmail || 'your email'}`}
      onClose={() => navigate('/')}
    >
      <EmailOtpModalContent
        initialEmail={displayEmail}
        onEmailChange={(val) => setDisplayEmail(val)}
        onVerified={() => navigate('/login?verified=1')}
      />
    </AuthModalShell>
  );
}

export function ForgotPasswordPage({ navigate }) {
  const initialToken =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('token') || '' : '';
  const [email, setEmail] = useState('');
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState(null);
  const { allPassed: isResetPasswordStrong } = evaluatePasswordStrength(newPassword);

  const handleRequest = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await authService.forgotPassword(email.trim());
      setStatusMsg('If an account matches that email, a password reset link has been sent.');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e) => {
    e.preventDefault();
    setError(null);
    if (!isResetPasswordStrong) {
      setError({ message: getPasswordPolicyError(newPassword) });
      return;
    }
    if (newPassword !== confirmPassword) {
      setError({ message: 'New passwords do not match.' });
      return;
    }
    setLoading(true);
    try {
      await authService.resetPassword({
        token: token.trim(),
        new_password: newPassword,
        confirm_password: confirmPassword,
      });
      setStatusMsg('Password updated cleanly. You can now sign in with your new password.');
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthModalShell
      titleId="forgot-modal-title"
      title="Reset password"
      subtitle="Request a password reset token or set a new password"
      onClose={() => navigate('/')}
    >
      <div className="auth-modal-form-wrap">
        <ApiAlert error={error} />
        {statusMsg && (
          <div className="alert alert-success" role="status">
            <span>{statusMsg}</span>
          </div>
        )}

        <form onSubmit={handleRequest} className="auth-modal-form">
          <div className="auth-modal-field">
            <label htmlFor="fp-email">Request reset link for email</label>
            <input
              id="fp-email"
              type="email"
              required
              placeholder="Enter your email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <UiButton type="submit" variant="outline" disabled={loading}>
            Send Reset Link
          </UiButton>
        </form>

        <form onSubmit={handleReset} className="auth-modal-form">
          <div className="auth-modal-field">
            <label htmlFor="rp-token">Reset token</label>
            <input
              id="rp-token"
              required
              placeholder="Paste reset token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </div>
          <div className="auth-modal-field">
            <label htmlFor="rp-new">New password</label>
            <input
              id="rp-new"
              type="password"
              minLength={8}
              required
              aria-describedby="rp-password-checklist"
              placeholder="Min 8 characters"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <PasswordStrengthChecklist id="rp-password-checklist" password={newPassword} />
          </div>
          <div className="auth-modal-field">
            <label htmlFor="rp-confirm">Confirm new password</label>
            <input
              id="rp-confirm"
              type="password"
              minLength={8}
              required
              placeholder="Re-enter new password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>
          <button type="submit" className="auth-confirm-btn" disabled={loading || !isResetPasswordStrong}>
            {loading ? 'Updating...' : 'Complete Password Reset'}
          </button>
        </form>

        <p className="auth-modal-signup-note">
          <button
            type="button"
            className="auth-inline-blue-link auth-inline-underline"
            onClick={() => navigate('/login')}
          >
            Back to Login
          </button>
        </p>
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
    <div className="admin-auth-page fade-in">
      <header>
        <PaySplitLogo />
      </header>

      <main className="admin-auth-box stack-md">
        <div className="stack-xs">
          <h1>Welcome back!</h1>
          <p className="muted text-sm">Sign in to the PaySplit Operations Console.</p>
        </div>

        <SessionExpiredBanner message={sessionExpiredReason} onDismiss={clearExpiredBanner} />
        <ApiAlert error={error} />

        <form onSubmit={handleSubmit} className="stack-md">
          <div>
            <label htmlFor="admin-email">Email</label>
            <input
              id="admin-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@paysplit.ng"
            />
          </div>

          <div>
            <label htmlFor="admin-password">Password</label>
            <div className="password-input-wrap">
              <input
                id="admin-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="password-eye-btn"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <div className="row-between text-sm">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', marginBottom: 0, fontWeight: 500 }}>
              <input
                id="admin-remember"
                type="checkbox"
                style={{ width: 'auto' }}
                checked={rememberDays}
                onChange={(e) => setRememberDays(e.target.checked)}
              />
              <span>Remember for 30 days</span>
            </label>

            <UiButton variant="textlink" size="sm" onClick={() => navigate('/admin/forgot-password')}>
              Forgot password
            </UiButton>
          </div>

          <UiButton type="submit" variant="primary" size="lg" disabled={loading}>
            {loading ? 'Signing in...' : 'Confirm'}
          </UiButton>
        </form>
      </main>

      <footer className="admin-auth-footer">
        Paysplit 2026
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
  const { allPassed: isAdminResetPasswordStrong } = evaluatePasswordStrength(newPassword);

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
    if (!isAdminResetPasswordStrong) {
      setError({ message: getPasswordPolicyError(newPassword) });
      return;
    }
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
              aria-describedby="adm-rp-password-checklist"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <PasswordStrengthChecklist id="adm-rp-password-checklist" password={newPassword} />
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
          <UiButton type="submit" variant="primary" size="lg" disabled={loading || !isAdminResetPasswordStrong}>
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
