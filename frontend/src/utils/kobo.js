/**
 * Exact integer-kobo and basis-point helpers using BigInt.
 * Never convert Naira values through IEEE-754 floats.
 */

const KOBO_REGEX = /^(0|[1-9][0-9]*)$/;
const NAIRA_INPUT_REGEX = /^\d+(?:\.\d{0,2})?$/;

export function parseKobo(value) {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new RangeError('Kobo value must be non-negative');
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError('Numeric kobo value must be a non-negative safe integer');
    }
    return BigInt(value);
  }
  const str = String(value ?? '0').trim();
  if (!KOBO_REGEX.test(str)) {
    throw new RangeError(`Invalid integer kobo string: ${str}`);
  }
  return BigInt(str);
}

export function formatNairaFromKobo(koboValue, { withSymbol = true, includeKobo = true } = {}) {
  const kobo = parseKobo(koboValue);
  const naira = kobo / 100n;
  const rem = kobo % 100n;
  const nairaStr = naira.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const prefix = withSymbol ? '₦' : '';
  if (!includeKobo && rem === 0n) {
    return `${prefix}${nairaStr}`;
  }
  return `${prefix}${nairaStr}.${rem.toString().padStart(2, '0')}`;
}

export function nairaInputToKoboString(input) {
  const raw = String(input ?? '').replace(/,/g, '').trim();
  if (!raw) {
    throw new RangeError('Amount is required');
  }
  if (!NAIRA_INPUT_REGEX.test(raw)) {
    throw new RangeError('Enter a valid non-negative Naira amount (up to 2 decimal places)');
  }
  const [whole, frac = ''] = raw.split('.');
  const kobo = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  return kobo.toString();
}

export function koboStringToNairaInput(koboValue) {
  const kobo = parseKobo(koboValue);
  const whole = kobo / 100n;
  const rem = kobo % 100n;
  if (rem === 0n) return whole.toString();
  return `${whole.toString()}.${rem.toString().padStart(2, '0')}`;
}

export function formatPercentFromBps(bpsValue) {
  const bps = Number(bpsValue ?? 0);
  if (!Number.isFinite(bps) || bps < 0) return '0%';
  const pct = (bps / 100).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  return `${pct}%`;
}

export function percentInputToBps(percentInput) {
  const raw = String(percentInput ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
    throw new RangeError('Enter a valid percentage (0.01 to 100)');
  }
  const [whole, frac = ''] = raw.split('.');
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (bps < 1 || bps > 10000) {
    throw new RangeError('Percentage must be between 0.01% and 100%');
  }
  return bps;
}

export function formatUtcDateTime(isoString) {
  if (!isoString) return '—';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return String(isoString);
  return dt.toLocaleString('en-NG', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatUtcDate(isoString) {
  if (!isoString) return '—';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return String(isoString);
  return dt.toLocaleDateString('en-NG', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
}
