export const decimalZero = { units: 0n, scale: 0 };

export function parseDecimal(value) {
  const match = typeof value === 'string' && /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match || match[0] !== value) return null;
  const fraction = match[3] ?? '';
  return { units: BigInt(match[1] + match[2] + fraction), scale: fraction.length };
}

export function addDecimals(left, right, sign = 1n) {
  const scale = Math.max(left.scale, right.scale);
  return { units: left.units * 10n ** BigInt(scale - left.scale) +
    sign * right.units * 10n ** BigInt(scale - right.scale), scale };
}

export function decimalText({ units, scale }) {
  if (scale === 0) return String(units);
  const sign = units < 0n ? '-' : '';
  const digits = String(units < 0n ? -units : units).padStart(scale + 1, '0');
  return sign + digits.slice(0, -scale) + '.' + digits.slice(-scale);
}
