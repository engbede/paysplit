export const PASSWORD_RULES = [
  {
    id: 'min_length',
    label: 'At least 8 characters',
    test: (password) => password.length >= 8,
  },
  {
    id: 'uppercase',
    label: 'One uppercase letter (A-Z)',
    test: (password) => /[A-Z]/.test(password),
  },
  {
    id: 'lowercase',
    label: 'One lowercase letter (a-z)',
    test: (password) => /[a-z]/.test(password),
  },
  {
    id: 'number',
    label: 'One number (0-9)',
    test: (password) => /\d/.test(password),
  },
  {
    id: 'special',
    label: 'One special symbol (!@#$%...)',
    test: (password) => /[^A-Za-z0-9\s]/.test(password),
  },
];

export function evaluatePasswordStrength(password) {
  const value = typeof password === 'string' ? password : '';
  const checks = PASSWORD_RULES.map((rule) => ({
    ...rule,
    passed: rule.test(value),
  }));
  const allPassed = checks.every((check) => check.passed);
  return {
    checks,
    allPassed,
    hasInput: value.length > 0,
  };
}

export function getPasswordPolicyError(password) {
  const { checks, allPassed } = evaluatePasswordStrength(password);
  if (allPassed) return '';
  const missing = checks.filter((check) => !check.passed).map((check) => check.label);
  return `Password requirements not met: ${missing.join(', ')}.`;
}
