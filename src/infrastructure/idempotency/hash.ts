import crypto from 'node:crypto';

export function stableStringify(value: unknown): string {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }

  const objectValue = value as Record<string, unknown>;
  const keys = Object.keys(value).sort();

  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(objectValue[key])}`).join(',')}}`;
}

export function hashRequestBody(body: unknown): string {
  const stableString = stableStringify(body);
  return crypto.createHash('sha256').update(stableString).digest('hex');
}
