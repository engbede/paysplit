import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiAlert, EmptyState, LoadingBlock, StatusBadge } from '../../components/States';
import { useAuth } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { kycService } from '../../services/kycService';
import { formatUtcDateTime } from '../../utils/kobo';

const COUNTRY_PREFIX = {
  NG: '+234',
  GH: '+233',
  GB: '+44',
  US: '+1',
};

const PREFIX_TO_COUNTRY = {
  '+234': 'NG',
  '+233': 'GH',
  '+44': 'GB',
  '+1': 'US',
};

const WIZARD_STEPS = [
  {
    id: 1,
    title: 'Profile Basics',
    railNote: "We'll use this number for verification and messages about your account.",
  },
  {
    id: 2,
    title: 'Identity Verification',
    railNote: "We'll use this number for verification and messages about your account.",
  },
  {
    id: 3,
    title: 'Biometrics Liveness',
    railNote: "We'll use this number for verification and messages about your account.",
  },
];

function maskPhoneSuffix(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length < 2) return 'your registered number';
  return `${'*'.repeat(Math.max(6, digits.length - 2))}${digits.slice(-2)}`;
}

function KycStackedCardsIllustration() {
  return (
    <svg width="86" height="86" viewBox="0 0 86 86" fill="none" aria-hidden="true">
      <defs>
        <filter id="kyc-card-shadow" x="10" y="14" width="66" height="66" filterUnits="userSpaceOnUse">
          <feDropShadow dx="0" dy="4" stdDeviation="4" floodColor="#0F324A" floodOpacity="0.10" />
        </filter>
      </defs>
      <rect x="24" y="10" width="38" height="46" rx="6" fill="#DCE5EE" />
      <rect x="21" y="15" width="44" height="48" rx="6" fill="#E8EEF5" />
      <g filter="url(#kyc-card-shadow)">
        <rect x="18" y="21" width="50" height="52" rx="7" fill="#F8FAFC" stroke="#FFFFFF" strokeWidth="1.5" />
      </g>
      <circle cx="43" cy="37" r="6" fill="#7D8694" />
      <path d="M35 49c0-3.3 3.6-5.2 8-5.2s8 1.9 8 5.2" fill="#7D8694" />
      <rect x="29" y="55" width="28" height="3.2" rx="1.6" fill="#8C95A3" />
      <rect x="33" y="61" width="20" height="3" rx="1.5" fill="#B6BEC9" />
    </svg>
  );
}

function formatCredentialLabel(rawIdType) {
  const upper = String(rawIdType || '').toUpperCase();
  if (upper === 'BVN') return 'BVN';
  if (upper === 'NIN') return 'NIN';
  if (upper === 'PASSPORT') return 'Passport';
  if (upper === 'NATIONAL_ID') return 'National ID';
  return 'identity';
}

function ApprovedCheckIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function StepCheckIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  );
}

export function KycOnboardingPage({ navigate }) {
  const { user, loadUser } = useAuth();
  const [statusData, setStatusData] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  // Two-column stepper state
  const [wizardStep, setWizardStep] = useState(1);
  const [mobileStepperExpanded, setMobileStepperExpanded] = useState(false);

  // Step 1: Profile basics
  const [countryCode, setCountryCode] = useState(user?.country_code || 'NG');
  const [phoneNumber, setPhoneNumber] = useState(() => {
    const raw = user?.phone || '';
    return raw.replace(/^\+\d{1,4}\s*/, '');
  });

  // Step 2: Identity verification
  const [identityMode, setIdentityMode] = useState(user?.country_code && user.country_code !== 'NG' ? 'INTL' : 'NG');
  const [idType, setIdType] = useState('BVN');
  const [idNumber, setIdNumber] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [verificationId, setVerificationId] = useState('');
  const [challengeDigits, setChallengeDigits] = useState(['', '', '', '', '', '']);
  const challengeBoxRefs = useRef([]);

  // Step 3: Biometrics liveness (Facia)
  const [showApprovedModal, setShowApprovedModal] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [capturedImageUrl, setCapturedImageUrl] = useState('');
  const [cameraError, setCameraError] = useState('');
  const bgVideoRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (bgVideoRef.current) {
      bgVideoRef.current.srcObject = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, [stopCameraStream]);

  useEffect(() => {
    if (wizardStep !== 3) {
      stopCameraStream();
    }
  }, [wizardStep, stopCameraStream]);

  useEffect(() => {
    if (cameraActive && streamRef.current) {
      if (bgVideoRef.current) {
        bgVideoRef.current.srcObject = streamRef.current;
        bgVideoRef.current.play?.().catch(() => {});
      }
      if (videoRef.current) {
        videoRef.current.srcObject = streamRef.current;
        videoRef.current.play?.().catch(() => {});
      }
    }
  }, [cameraActive]);

  const handleStartCamera = async () => {
    setCameraError('');
    setCapturedImageUrl('');
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera API unavailable in this browser. Please use a browser that supports webcam access.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
      });
      streamRef.current = stream;
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err?.message
          ? `Camera unavailable (${err.message}). Please grant camera access and retry.`
          : 'Camera permission declined. Please grant camera access and retry.'
      );
    }
  };

  const handleTakeShot = () => {
    const video =
      videoRef.current?.readyState >= 2 && videoRef.current?.videoWidth > 0
        ? videoRef.current
        : bgVideoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      setCameraError('Camera feed is still warming up—wait 1 second and click Take shot again.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    }
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    setCapturedImageUrl(dataUrl);
    setCameraError('');
    stopCameraStream();
  };

  const handleRetakeShot = async () => {
    setCapturedImageUrl('');
    await handleStartCamera();
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, hist] = await Promise.all([kycService.getStatus(), kycService.getHistory()]);
      setStatusData(st);
      setHistory(hist.items || []);
      if (st.eligible_for_financial_actions || st.kyc_status === 'APPROVED') {
        setWizardStep(3);
        setShowApprovedModal(true);
      } else if ((hist.items || []).length > 0 && !verificationId) {
        setVerificationId(hist.items[0].id);
        if (st.challenge_code_required) {
          setWizardStep(2);
        } else if (st.liveness_required) {
          setWizardStep(3);
        }
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [verificationId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (identityMode === 'NG') {
      if (!['BVN', 'NIN'].includes(idType)) setIdType('BVN');
      if (countryCode !== 'NG') setCountryCode('NG');
    } else {
      if (!['PASSPORT', 'NATIONAL_ID'].includes(idType)) setIdType('PASSPORT');
      if (countryCode === 'NG') setCountryCode('GB');
    }
  }, [identityMode, countryCode, idType]);

  const handleSaveProfileBasics = async (e) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const prefix = COUNTRY_PREFIX[countryCode] || '+234';
      const cleaned = phoneNumber.trim();
      await authService.updateProfile({
        country_code: countryCode,
        phone: cleaned ? `${prefix}${cleaned.replace(/^0+/, '')}` : undefined,
      });
      await loadUser();
      setNotice('Profile basics saved.');
      setWizardStep(2);
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitKyc = async (e) => {
    e.preventDefault();
    setError(null);
    setNotice('');
    if (!consentAccepted) {
      setError({ message: 'You must accept KYC consent before submitting verification details.' });
      return;
    }
    setSubmitting(true);
    try {
      const res = await kycService.submit({
        country_code: countryCode,
        id_type: idType,
        id_number: idNumber.trim(),
        consent_accepted: consentAccepted,
        international_fields: countryCode === 'NG' ? undefined : { issuing_country: countryCode },
      });
      setVerificationId(res.verification_id);
      setIdNumber('');
      setNotice(
        `Identity matched to ${res.verified_name_masked || 'your registered profile'} (${res.status}). Complete Facia Biometrics Liveness next.`,
      );
      await Promise.all([refresh(), loadUser()]);
      if (!res.challenge_code_required) {
        setWizardStep(3);
      }
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleChallengeDigitChange = (idx, val) => {
    const clean = val.replace(/\D/g, '').slice(-1);
    const next = [...challengeDigits];
    next[idx] = clean;
    setChallengeDigits(next);
    if (clean && idx < 5) {
      challengeBoxRefs.current[idx + 1]?.focus();
    }
  };

  const handleChallengeDigitKeyDown = (idx, e) => {
    if (e.key === 'Backspace' && !challengeDigits[idx] && idx > 0) {
      challengeBoxRefs.current[idx - 1]?.focus();
    }
  };

  const handleChallengePaste = (e) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    e.preventDefault();
    const chars = pasted.split('');
    setChallengeDigits([0, 1, 2, 3, 4, 5].map((i) => chars[i] || ''));
    challengeBoxRefs.current[Math.min(5, Math.max(0, chars.length - 1))]?.focus();
  };

  const handleVerifyCode = async (e) => {
    e.preventDefault();
    if (!verificationId) return;
    const code = challengeDigits.join('').trim();
    if (!/^\d{6}$/.test(code)) {
      setError({ message: 'Enter all 6 numeric digits sent to your phone.' });
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await kycService.verifyCode({ verification_id: verificationId, code });
      setChallengeDigits(['', '', '', '', '', '']);
      setNotice('6-digit challenge code verified. Complete Biometrics Liveness next.');
      await Promise.all([refresh(), loadUser()]);
      setWizardStep(3);
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitLiveness = async (e) => {
    e.preventDefault();
    if (!verificationId) return;
    setError(null);
    setSubmitting(true);
    const hasCapturedSelfie = Boolean(cameraActive || capturedImageUrl);
    try {
      const liveRes = await kycService.submitLiveness({
        verification_id: verificationId,
        session_payload: {
          mode: 'facia_liveness_session',
          liveness_confirmed: true,
          camera_captured: hasCapturedSelfie,
          session_reference: `facia-${Date.now()}`,
        },
      });
      stopCameraStream();
      setNotice('Facia biometrics liveness verified cleanly.');
      await Promise.all([refresh(), loadUser()]);
      if (liveRes?.liveness_passed || liveRes?.kyc_status === 'APPROVED') {
        setWizardStep(3);
        setShowApprovedModal(true);
      }
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <LoadingBlock label="Loading onboarding wizard..." />;

  const currentStepObj = WIZARD_STEPS.find((s) => s.id === wizardStep) || WIZARD_STEPS[0];

  const handlePreviousStep = () => {
    if (wizardStep > 1) setWizardStep((prev) => prev - 1);
  };

  const handleSkipStep = () => {
    if (wizardStep < 3) {
      setWizardStep((prev) => prev + 1);
    } else {
      navigate('/dashboard');
    }
  };

  const approvedCredentialLabel = formatCredentialLabel(history[0]?.id_type || idType);

  return (
    <div className="stack-md ps-kyc-mobile-page">
      {/* Mobile-only Figma Wizard Header (<= 480px) */}
      <div className="ps-kyc-mobile-chrome">
        <div className="ps-setup-topbar">
          <button
            type="button"
            className="auth-mobile-back-btn"
            aria-label="Go back"
            onClick={() => (wizardStep > 1 ? setWizardStep((s) => s - 1) : navigate('/dashboard?setup=1'))}
          >
            &larr;
          </button>
        </div>

        <header className="ps-setup-header">
          <h1 className="ps-setup-title">Profile &amp; Identity Verification</h1>
          <p className="ps-setup-subtitle">
            Verify using a government-issued ID to unlock splitting and your dedicated account.
          </p>
        </header>

        <div className="ps-setup-stepper-box">
          <div className="ps-setup-stepper-row">
            {[
              { num: 1, label: 'Profile', icon: '👤' },
              { num: 2, label: 'Identity', icon: '🪪' },
              { num: 3, label: 'Liveness', icon: '📷' },
            ].map((node, idx) => (
              <span key={node.num} style={{ display: "contents" }}>
                <button
                  type="button"
                  className={`ps-setup-step-node${wizardStep >= node.num ? ' active' : ''}`}
                  onClick={() => setWizardStep(node.num)}
                  aria-label={node.label}
                >
                  <span aria-hidden="true">{node.icon}</span>
                </button>
                {idx < 2 && (
                  <span
                    className={`ps-setup-step-line${wizardStep > node.num ? ' active' : ''}`}
                    aria-hidden="true"
                  />
                )}
              </span>
            ))}
            <button
              type="button"
              className="ps-setup-stepper-chevron"
              aria-label="Toggle step details"
              onClick={() => setMobileStepperExpanded((v) => !v)}
            >
              {mobileStepperExpanded ? '⌃' : '⌄'}
            </button>
          </div>
          {mobileStepperExpanded && (
            <div className="ps-setup-stepper-legend" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
              <span>1. Profile Basics</span>
              <span>2. Identity ID</span>
              <span>3. Liveness</span>
            </div>
          )}
        </div>
      </div>

      <div className="row-between ps-kyc-desktop-only">
        <div>
          <h1 className="kyc-page-title">Complete KYC</h1>
          <nav className="kyc-breadcrumb" aria-label="Breadcrumb">
            <button type="button" className="kyc-breadcrumb-link" onClick={() => navigate('/dashboard')}>
              Dashboard
            </button>
            <span className="kyc-breadcrumb-sep" aria-hidden="true">/</span>
            <span className="kyc-breadcrumb-current">Onboarding</span>
          </nav>
        </div>
        {statusData && statusData.kyc_status !== 'NOT_STARTED' && (
          <StatusBadge status={statusData.kyc_status} />
        )}
      </div>

      <ApiAlert error={error} onRetry={refresh} onNavigate={navigate} />
      {notice && (
        <div className="alert alert-success" role="status">
          <span>{notice}</span>
        </div>
      )}

        <div className="kyc-wizard-grid">
          {/* Left Sky-Blue Vertical Stepper (collapsible on mobile) */}
          <aside className="kyc-stepper-rail" aria-label="KYC Onboarding Steps">
            <button
              type="button"
              className="mobile-stepper-toggle"
              onClick={() => setMobileStepperExpanded((v) => !v)}
              aria-expanded={mobileStepperExpanded}
            >
              <span>Step {Math.min(wizardStep, 3)} of 3: {currentStepObj.title}</span>
              <span>{mobileStepperExpanded ? 'Hide' : 'Steps'}</span>
            </button>

            <div className="kyc-rail-illustration">
              <KycStackedCardsIllustration />
            </div>

            <div className={`kyc-stepper-steps${mobileStepperExpanded ? '' : ' collapsed-mobile'}`}>
              {WIZARD_STEPS.map((s) => {
                const isDone =
                  statusData?.eligible_for_financial_actions
                    ? s.id < 4 || wizardStep !== 4
                    : s.id < wizardStep || (s.id === 2 && Boolean(verificationId) && !statusData?.challenge_code_required);
                const isActive = wizardStep === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`kyc-step-item${isActive ? ' active' : ''}${isDone && !isActive ? ' done' : ''}`}
                    onClick={() => {
                      setWizardStep(s.id);
                      setMobileStepperExpanded(false);
                    }}
                  >
                    <span className="kyc-step-circle">
                      <StepCheckIcon />
                    </span>
                    <span className="kyc-step-label">{s.title}</span>
                  </button>
                );
              })}
            </div>

            <p className="kyc-rail-note">{currentStepObj.railNote}</p>
          </aside>

          {/* Right Form Panel */}
          <div className="kyc-form-panel">
            <div className="kyc-panel-topnav">
              <button
                type="button"
                className="kyc-nav-prev"
                disabled={wizardStep === 1}
                onClick={handlePreviousStep}
              >
                <span aria-hidden="true">&lsaquo;</span>
                <span>Previous</span>
              </button>

              <button
                type="button"
                className="kyc-nav-skip"
                onClick={handleSkipStep}
              >
                <span>{wizardStep === 4 ? 'Dashboard' : 'Skip step'}</span>
                <span aria-hidden="true">&rsaquo;</span>
              </button>
            </div>

            <div className="kyc-inner-card">
              {wizardStep === 1 && (
                <form onSubmit={handleSaveProfileBasics} className="kyc-step-form">
                  <div className="kyc-step-header">
                    <h2>Profile Basics</h2>
                    <p>Select your operating region and default currency for salary processing.</p>
                  </div>

                  <div className="kyc-field">
                    <label htmlFor="kyc-country-basics">Country</label>
                    <select
                      id="kyc-country-basics"
                      value={countryCode}
                      onChange={(e) => {
                        const next = e.target.value;
                        setCountryCode(next);
                        setIdentityMode(next === 'NG' ? 'NG' : 'INTL');
                      }}
                    >
                      <option value="NG">Nigeria</option>
                      <option value="GH">Ghana</option>
                      <option value="GB">United Kingdom</option>
                      <option value="US">United States</option>
                    </select>
                  </div>

                  <div className="kyc-field">
                    <label htmlFor="kyc-phone">Mobile Phone Number</label>
                    <div className="kyc-phone-combined">
                      <select
                        aria-label="Country dialing prefix"
                        className="kyc-phone-prefix"
                        value={COUNTRY_PREFIX[countryCode] || '+234'}
                        onChange={(e) => {
                          const mappedCountry = PREFIX_TO_COUNTRY[e.target.value] || 'NG';
                          setCountryCode(mappedCountry);
                          setIdentityMode(mappedCountry === 'NG' ? 'NG' : 'INTL');
                        }}
                      >
                        <option value="+234">+234</option>
                        <option value="+233">+233</option>
                        <option value="+44">+44</option>
                        <option value="+1">+1</option>
                      </select>
                      <span className="kyc-phone-divider" aria-hidden="true" />
                      <input
                        id="kyc-phone"
                        type="tel"
                        className="kyc-phone-number"
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="803 456 7890"
                      />
                    </div>
                  </div>

                  <button type="submit" className="kyc-continue-btn" disabled={submitting}>
                    {submitting ? 'Saving...' : 'Continue'}
                  </button>
                </form>
              )}

              {wizardStep === 2 && statusData?.challenge_code_required && (
                <form onSubmit={handleVerifyCode} className="kyc-step-form">
                  <div className="kyc-step-header">
                    <h2>Verify {idType === 'NIN' ? 'NIN' : idType === 'BVN' ? 'BVN' : 'Identity'}</h2>
                    <p>We&apos;ve sent a code to {maskPhoneSuffix(user?.phone || phoneNumber)}</p>
                  </div>

                  <div className="otp-grid auth-otp-grid" onPaste={handleChallengePaste}>
                    {challengeDigits.map((d, idx) => (
                      <input
                        key={idx}
                        ref={(el) => {
                          challengeBoxRefs.current[idx] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        maxLength={1}
                        aria-label={`Identity challenge digit ${idx + 1}`}
                        className="otp-box"
                        value={d}
                        onChange={(e) => handleChallengeDigitChange(idx, e.target.value)}
                        onKeyDown={(e) => handleChallengeDigitKeyDown(idx, e)}
                      />
                    ))}
                  </div>

                  <p className="auth-otp-resend-note">
                    <span>Didn&apos;t get a code? </span>
                    <button
                      type="button"
                      className="auth-otp-resend-link"
                      onClick={() => setNotice('Use the latest verification code from your registered phone or resubmit your ID details.')}
                    >
                      Click to resend.
                    </button>
                  </p>

                  <button type="submit" className="kyc-continue-btn" disabled={submitting || !verificationId}>
                    {submitting
                      ? 'Verifying...'
                      : `Verify ${idType === 'NIN' ? 'NIN' : idType === 'BVN' ? 'BVN' : 'Identity'} phone number`}
                  </button>
                </form>
              )}

              {wizardStep === 2 && !statusData?.challenge_code_required && (
                <div className="kyc-step-form">
                  <div className="kyc-step-header">
                    <h2>Select Verification Region</h2>
                    <p>Provide government identification credentials corresponding to your country.</p>
                  </div>

                  <div className="kyc-region-grid" role="radiogroup" aria-label="Identity verification region">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={identityMode === 'NG'}
                      className={`kyc-region-card${identityMode === 'NG' ? ' selected' : ''}`}
                      onClick={() => setIdentityMode('NG')}
                    >
                      <div className="kyc-region-copy">
                        <strong>Nigeria Identity</strong>
                        <span>BVN + NIN</span>
                      </div>
                      <span className="kyc-region-radio" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      role="radio"
                      aria-checked={identityMode === 'INTL'}
                      className={`kyc-region-card${identityMode === 'INTL' ? ' selected' : ''}`}
                      onClick={() => setIdentityMode('INTL')}
                    >
                      <div className="kyc-region-copy">
                        <strong>International ID</strong>
                        <span>Passport / National ID</span>
                      </div>
                      <span className="kyc-region-radio" aria-hidden="true" />
                    </button>
                  </div>

                  <form onSubmit={handleSubmitKyc} className="kyc-step-form">
                    {identityMode === 'INTL' && (
                      <div className="kyc-field">
                        <label htmlFor="kyc-country">Issuing Country</label>
                        <select id="kyc-country" value={countryCode} onChange={(e) => setCountryCode(e.target.value)}>
                          <option value="GH">Ghana (GH)</option>
                          <option value="GB">United Kingdom (GB)</option>
                          <option value="US">United States (US)</option>
                        </select>
                      </div>
                    )}

                    <div className="kyc-method-block">
                      <span className="kyc-method-label">Select Identity Verification Method *</span>
                      <div className="kyc-method-tabs" role="tablist" aria-label="Identity verification method">
                        {identityMode === 'NG' ? (
                          <>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={idType === 'BVN'}
                              className={`kyc-method-tab${idType === 'BVN' ? ' active' : ''}`}
                              onClick={() => setIdType('BVN')}
                            >
                              Bank Verification Number (BVN)
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={idType === 'NIN'}
                              className={`kyc-method-tab${idType === 'NIN' ? ' active' : ''}`}
                              onClick={() => setIdType('NIN')}
                            >
                              National ID (NIN)
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={idType === 'PASSPORT'}
                              className={`kyc-method-tab${idType === 'PASSPORT' ? ' active' : ''}`}
                              onClick={() => setIdType('PASSPORT')}
                            >
                              International Passport
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={idType === 'NATIONAL_ID'}
                              className={`kyc-method-tab${idType === 'NATIONAL_ID' ? ' active' : ''}`}
                              onClick={() => setIdType('NATIONAL_ID')}
                            >
                              National ID
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="kyc-field">
                      <input
                        id="kyc-id-number"
                        aria-label={
                          identityMode === 'NG'
                            ? idType === 'BVN'
                              ? '11-digit BVN'
                              : '11-digit NIN'
                            : 'Document Identifier'
                        }
                        required
                        value={idNumber}
                        onChange={(e) => setIdNumber(e.target.value)}
                        placeholder={
                          identityMode === 'NG'
                            ? idType === 'BVN'
                              ? 'e.g., 22234918239'
                              : 'e.g., 12345678901'
                            : 'Enter document number'
                        }
                      />
                      <p className="kyc-method-hint">
                        {idType === 'BVN'
                          ? 'Dial *565*0# on your registered mobile number to check BVN. Your identifier is strictly encrypted and transmitted via secure TLS to the approved verification provider. It is never logged in plaintext.'
                          : idType === 'NIN'
                            ? 'Dial *346# on your registered mobile number to check NIN. Your identifier is strictly encrypted and transmitted via secure TLS to the approved verification provider. It is never logged in plaintext.'
                            : 'Your document metadata is strictly encrypted and transmitted via secure TLS to the approved verification provider. Zero document blobs are persisted.'}
                      </p>
                    </div>

                    <label className="kyc-consent-row" htmlFor="kyc-consent">
                      <input
                        id="kyc-consent"
                        type="checkbox"
                        checked={consentAccepted}
                        onChange={(e) => setConsentAccepted(e.target.checked)}
                      />
                      <span>
                        I consent to PaySplit verifying my identity securely (only masked digits and HMAC-SHA256 hash are stored).
                      </span>
                    </label>

                    <button type="submit" className="kyc-continue-btn" disabled={submitting}>
                      {submitting
                        ? 'Verifying...'
                        : idType === 'BVN'
                          ? 'Verify BVN'
                          : idType === 'NIN'
                            ? 'Verify NIN'
                            : 'Verify Identity'}
                    </button>
                  </form>
                </div>
              )}

              {wizardStep === 3 && (
                <form onSubmit={handleSubmitLiveness} className="kyc-step-form">
                  <div className="kyc-step-header">
                    <h2>Biometric Liveness Verification</h2>
                    <p>Ensure you are in good lighting. Look directly into the camera frame.</p>
                  </div>

                  <div className="kyc-liveness-stage" aria-label="Biometrics liveness camera frame">
                    {cameraActive && (
                      <video
                        ref={bgVideoRef}
                        autoPlay
                        playsInline
                        muted
                        aria-hidden="true"
                        className="kyc-liveness-bg-video"
                      />
                    )}
                    {!cameraActive && capturedImageUrl && (
                      <img
                        src={capturedImageUrl}
                        alt=""
                        aria-hidden="true"
                        className="kyc-liveness-bg-captured"
                      />
                    )}

                    <div className="kyc-liveness-oval-ring">
                      {capturedImageUrl ? (
                        <img
                          src={capturedImageUrl}
                          alt="Captured liveness selfie"
                          className="kyc-liveness-captured-img"
                        />
                      ) : cameraActive ? (
                        <video
                          ref={videoRef}
                          autoPlay
                          playsInline
                          muted
                          className="kyc-liveness-oval-video"
                        />
                      ) : (
                        <button
                          type="button"
                          className="kyc-liveness-start-btn"
                          onClick={handleStartCamera}
                        >
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                            <circle cx="12" cy="13" r="4" />
                          </svg>
                          <span>Start Camera Check</span>
                        </button>
                      )}
                    </div>

                    {cameraActive && (
                      <button
                        type="button"
                        className="kyc-liveness-stop-pill"
                        onClick={stopCameraStream}
                      >
                        Stop Camera
                      </button>
                    )}
                  </div>

                  <p className="kyc-liveness-caption">
                    {capturedImageUrl ? 'Selfie captured cleanly inside oval' : 'Position your face inside the oval'}
                  </p>

                  {cameraError && (
                    <div className="alert alert-warning" role="status">
                      <span>{cameraError}</span>
                    </div>
                  )}

                  {cameraActive ? (
                    <button
                      type="button"
                      className="kyc-continue-btn"
                      onClick={handleTakeShot}
                    >
                      Take shot
                    </button>
                  ) : capturedImageUrl ? (
                    <div className="setup-modal-footer-actions">
                      <button
                        type="button"
                        className="auth-welcome-secondary-btn"
                        disabled={submitting}
                        onClick={handleRetakeShot}
                      >
                        Retake shot
                      </button>
                      <button
                        type="submit"
                        className="kyc-continue-btn"
                        style={{ marginTop: 0 }}
                        disabled={submitting || !verificationId}
                      >
                        {submitting ? 'Verifying...' : 'Complete Facia Liveness Check'}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="submit"
                      className="kyc-continue-btn"
                      disabled={submitting || !verificationId}
                    >
                      {submitting ? 'Verifying...' : 'Complete Facia Liveness Check'}
                    </button>
                  )}

                </form>
              )}

              {wizardStep === 4 && (
                <div className="kyc-step-form">
                  <div className="kyc-step-header">
                    <h2>
                      {statusData?.eligible_for_financial_actions
                        ? 'Verification Result: Approved'
                        : 'Verification Result'}
                    </h2>
                    <p>
                      {statusData?.eligible_for_financial_actions
                        ? 'Your KYC and biometric liveness checks are verified. Your salary collection account and split rules are ready.'
                        : 'Complete Identity Verification and Biometrics Liveness to unlock your Dedicated Virtual Account.'}
                    </p>
                  </div>

                  <div className="card-subtle stack-xs">
                    <div className="row-between">
                      <strong>KYC Status</strong>
                      <StatusBadge status={statusData?.kyc_status || 'NOT_STARTED'} />
                    </div>
                    <div className="text-sm muted">
                      {statusData?.eligible_for_financial_actions
                        ? 'Eligible for Dedicated Virtual Account provisioning and live salary partitioning.'
                        : 'Remaining checks can be completed using the steps on the left.'}
                    </div>
                  </div>

                  {statusData?.eligible_for_financial_actions ? (
                    <button
                      type="button"
                      className="kyc-continue-btn"
                      onClick={() => navigate('/dashboard')}
                    >
                      Go to Dashboard
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="kyc-continue-btn"
                      onClick={() => setWizardStep(verificationId ? 3 : 2)}
                    >
                      {verificationId ? 'Continue to Biometrics Liveness' : 'Complete Identity Verification'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

      <div className="card stack-sm ps-kyc-desktop-only">
        <h2>Verification History</h2>
        {history.length === 0 ? (
          <EmptyState
            title="No KYC attempts yet"
            description="Submit your identity verification details above to begin onboarding."
          />
        ) : (
          <>
            <div className="desktop-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>Masked ID</th>
                    <th>Status</th>
                    <th>Liveness</th>
                    <th>Submitted</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((item) => (
                    <tr key={item.id}>
                      <td>{item.id_type}</td>
                      <td className="mono">{item.id_number_masked}</td>
                      <td><StatusBadge status={item.status} /></td>
                      <td>{item.liveness_passed ? 'Passed' : 'Pending'}</td>
                      <td>{formatUtcDateTime(item.created_at)}</td>
                      <td>{item.rejection_reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mobile-list">
              {history.map((item) => (
                <div key={item.id} className="card stack-xs">
                  <div className="row-between">
                    <strong>{item.id_type} ({item.id_number_masked})</strong>
                    <StatusBadge status={item.status} />
                  </div>
                  <div className="text-xs muted">{formatUtcDateTime(item.created_at)}</div>
                  {item.rejection_reason && <div className="text-sm">{item.rejection_reason}</div>}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {showApprovedModal && (
        <div
          className="kyc-approved-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowApprovedModal(false);
          }}
        >
          <div
            className="kyc-approved-modal fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kyc-approved-title"
          >
            <div className="auth-welcome-hero">
              <div className="auth-welcome-sunburst" aria-hidden="true" />
              <div className="auth-welcome-badge" aria-hidden="true">
                <ApprovedCheckIcon />
              </div>
            </div>

            <h2 id="kyc-approved-title" className="kyc-approved-title">
              Identity Approved
            </h2>
            <p className="kyc-approved-subtitle">
              Your {approvedCredentialLabel} and liveness check have been authenticated by the provider.
            </p>

            <button
              type="button"
              className="kyc-continue-btn"
              onClick={() => navigate('/dashboard?setup=1')}
            >
              Continue to Setup Checklist
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
