import { useEffect, useState } from 'react';
import { ArrowRightIcon, PaySplitLogo } from '../../components/DesignSystem';

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function AppleStoreIcon() {
  return (
    <svg
      width="20"
      height="24"
      viewBox="0 0 384 512"
      fill="currentColor"
      aria-hidden="true"
      className="landing-store-icon"
    >
      <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
    </svg>
  );
}

function GooglePlayIcon() {
  return (
    <svg
      width="20"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="landing-store-icon"
    >
      <path
        d="M3.61 1.814L13.793 12 3.61 22.186a1.75 1.75 0 0 1-.61-1.335V3.149c0-.517.224-.998.61-1.335z"
        fill="#FFFFFF"
      />
      <path
        d="M17.207 8.586L14.5 11.293 5.293 2.086l11.914 6.5z"
        fill="rgba(255,255,255,0.82)"
      />
      <path
        d="M17.207 15.414l-11.914 6.5L14.5 12.707l2.707 2.707z"
        fill="rgba(255,255,255,0.82)"
      />
      <path
        d="M20.618 10.483a1.75 1.75 0 0 1 0 3.034l-2.55 1.39-2.861-2.907 2.861-2.907 2.55 1.39z"
        fill="rgba(255,255,255,0.92)"
      />
    </svg>
  );
}

function StoreBadges({ onInstallClick }) {
  return (
    <>
      <button
        type="button"
        className="landing-store-badge"
        aria-label="Download on the App Store"
        onClick={() => onInstallClick('ios')}
      >
        <AppleStoreIcon />
        <span className="landing-store-copy">
          <span className="landing-store-eyebrow">Download on the</span>
          <span className="landing-store-title">App Store</span>
        </span>
      </button>

      <button
        type="button"
        className="landing-store-badge"
        aria-label="Download on the Google play"
        onClick={() => onInstallClick('android')}
      >
        <GooglePlayIcon />
        <span className="landing-store-copy">
          <span className="landing-store-eyebrow">Download on the</span>
          <span className="landing-store-title">Google play</span>
        </span>
      </button>
    </>
  );
}

export function LandingPage({ navigate, isBackdrop = false }) {
  const [deferredPrompt, setDeferredPrompt] = useState(
    () => (typeof window !== 'undefined' ? window.__paysplitDeferredPrompt || null : null)
  );
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [selectedPlatform, setSelectedPlatform] = useState('android');
  const [installNotice, setInstallNotice] = useState('');

  useEffect(() => {
    if (isBackdrop || typeof window === 'undefined') return undefined;

    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      window.__paysplitDeferredPrompt = e;
      setDeferredPrompt(e);
    };

    const handleAppInstalled = () => {
      window.__paysplitDeferredPrompt = null;
      setDeferredPrompt(null);
      setInstallNotice('PaySplit has been added to your device.');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [isBackdrop]);

  useEffect(() => {
    if (!showInstallModal || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowInstallModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showInstallModal]);

  const openInstallModal = (platform) => {
    setSelectedPlatform(platform);
    setInstallNotice('');
    setShowInstallModal(true);
  };

  const handleNativeInstall = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const result = await deferredPrompt.userChoice;
    if (result?.outcome === 'accepted') {
      window.__paysplitDeferredPrompt = null;
      setDeferredPrompt(null);
      setInstallNotice('Installing PaySplit onto your device...');
    }
  };

  return (
    <>
      {/* Desktop (>= 768px): Full-bleed /images/landing-bg.jpg hero with centered nav links & store badges */}
      <div className="landing-desktop-stage">
        <header className="landing-topbar">
          <div className="landing-topbar-brand">
            <PaySplitLogo onDark />
          </div>

          <nav className="landing-topbar-nav" aria-label="Primary navigation">
            <a href="#about" className="landing-nav-link">
              About PaySplit
            </a>
            <a href="#blog" className="landing-nav-link">
              Blog
            </a>
            <a href="#contact" className="landing-nav-link">
              Contact
            </a>
          </nav>

          <div className="landing-topbar-actions">
            <button
              type="button"
              className="landing-login-link"
              onClick={() => navigate('/login')}
            >
              <span>Login</span>
              <ArrowRightIcon />
            </button>

            <button
              type="button"
              className="landing-get-started-btn"
              onClick={() => navigate('/register')}
            >
              <span>Get Started</span>
              <ArrowRightIcon />
            </button>
          </div>
        </header>

        <div className="landing-store-slot">
          <StoreBadges onInstallClick={openInstallModal} />
        </div>
      </div>

      {/* Mobile (< 768px): Stacked fallback with top bar actions, nav links, legible headline, store badges, and laptop crop */}
      <div className="landing-mobile-stage">
        <div>
          <header className="landing-mobile-topbar">
            <PaySplitLogo onDark />

            <div className="landing-mobile-topbar-actions">
              <button
                type="button"
                className="landing-login-link"
                onClick={() => navigate('/login')}
              >
                <span>Login</span>
                <ArrowRightIcon />
              </button>

              <button
                type="button"
                className="landing-get-started-btn landing-get-started-btn-sm"
                onClick={() => navigate('/register')}
              >
                <span>Get Started</span>
                <ArrowRightIcon />
              </button>
            </div>
          </header>

          <nav className="landing-mobile-nav" aria-label="Primary navigation">
            <a href="#about" className="landing-nav-link">
              About PaySplit
            </a>
            <a href="#blog" className="landing-nav-link">
              Blog
            </a>
            <a href="#contact" className="landing-nav-link">
              Contact
            </a>
          </nav>
        </div>

        <main>
          <h1 className="landing-mobile-headline">
            We automate salary partitions that ignite financial clarity.
          </h1>

          <div className="landing-mobile-stores">
            <StoreBadges onInstallClick={openInstallModal} />
          </div>
        </main>

        <div
          className="landing-mobile-preview"
          role="img"
          aria-label="PaySplit salary partitioning laptop dashboard preview"
        />
      </div>

      {showInstallModal && (
        <div
          className="pwa-modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowInstallModal(false);
          }}
        >
          <div
            className="pwa-modal-card fade-in"
            role="dialog"
            aria-modal="true"
            aria-labelledby="install-pwa-title"
          >
            <div className="pwa-modal-header">
              <PaySplitLogo onDark />
              <button
                type="button"
                className="pwa-modal-close"
                aria-label="Close install dialog"
                onClick={() => setShowInstallModal(false)}
              >
                <CloseIcon />
              </button>
            </div>

            <div className="pwa-modal-intro">
              <h2 id="install-pwa-title">Install PaySplit on Your Phone</h2>
              <p>
                Install PaySplit as a standalone mobile app for quick home-screen access to your salary splits and goal wallets.
              </p>
            </div>

            {installNotice && (
              <div className="pwa-install-status" role="status">
                {installNotice}
              </div>
            )}

            {deferredPrompt && (
              <button
                type="button"
                className="pwa-native-install-btn"
                onClick={handleNativeInstall}
              >
                Install PaySplit App Now
              </button>
            )}

            <div className="pwa-platform-tabs" role="tablist" aria-label="Choose mobile platform">
              <button
                type="button"
                role="tab"
                aria-selected={selectedPlatform === 'ios'}
                className={`pwa-platform-tab${selectedPlatform === 'ios' ? ' active' : ''}`}
                onClick={() => setSelectedPlatform('ios')}
              >
                iOS (Safari)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={selectedPlatform === 'android'}
                className={`pwa-platform-tab${selectedPlatform === 'android' ? ' active' : ''}`}
                onClick={() => setSelectedPlatform('android')}
              >
                Android (Chrome)
              </button>
            </div>

            {selectedPlatform === 'ios' ? (
              <div className="pwa-guide-card active" role="tabpanel" aria-label="iOS (Safari) install steps">
                <div className="pwa-guide-title">iOS (Safari)</div>
                <ol className="pwa-guide-steps">
                  <li>
                    Tap <strong>Share</strong> in the bottom Safari toolbar.
                  </li>
                  <li>
                    Select <strong>Add to Home Screen</strong> and confirm.
                  </li>
                </ol>
              </div>
            ) : (
              <div className="pwa-guide-card active" role="tabpanel" aria-label="Android (Chrome) install steps">
                <div className="pwa-guide-title">Android (Chrome)</div>
                <ol className="pwa-guide-steps">
                  <li>
                    Tap <strong>Menu (&#8942;)</strong> in the top-right corner.
                  </li>
                  <li>
                    Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                  </li>
                </ol>
              </div>
            )}

            <div className="pwa-modal-footer">
              <button
                type="button"
                className="pwa-continue-web-link"
                onClick={() => {
                  setShowInstallModal(false);
                  navigate('/register');
                }}
              >
                <span>Continue in Web Browser</span>
                <ArrowRightIcon />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
