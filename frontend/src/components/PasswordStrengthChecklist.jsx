import { evaluatePasswordStrength } from '../utils/passwordPolicy';

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function FailIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function IdleDotIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="5" />
    </svg>
  );
}

export function PasswordStrengthChecklist({ password, id = 'password-strength-checklist' }) {
  const { checks, allPassed, hasInput } = evaluatePasswordStrength(password);

  return (
    <div id={id} className="password-checklist" aria-live="polite">
      <div className="password-checklist-header">
        <span className="password-checklist-title">Password requirements</span>
        {hasInput && (
          <span className={`password-checklist-badge ${allPassed ? 'is-pass' : 'is-fail'}`}>
            {allPassed ? 'Strong password' : 'Incomplete'}
          </span>
        )}
      </div>

      <ul className="password-checklist-list">
        {checks.map((rule) => {
          const stateClass = rule.passed ? 'is-pass' : hasInput ? 'is-fail' : 'is-idle';
          return (
            <li key={rule.id} className={`password-checklist-item ${stateClass}`}>
              <span className="password-checklist-icon" aria-hidden="true">
                {rule.passed ? <CheckIcon /> : hasInput ? <FailIcon /> : <IdleDotIcon />}
              </span>
              <span>{rule.label}</span>
            </li>
          );
        })}
      </ul>

      {hasInput && !allPassed && (
        <p className="password-checklist-hint" role="status">
          Meet all 5 password requirements above before submitting.
        </p>
      )}
    </div>
  );
}
