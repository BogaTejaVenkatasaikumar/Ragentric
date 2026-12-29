export const EMAIL_PATTERN = '^[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}$';
export const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export const SUPPORT_EMAIL_ERROR =
  'Customer Support Email must be a valid email address (e.g. support@yourcompany.com).';

export function isValidSupportEmail(value: string): boolean {
  const trimmed = value.trim();
  return !trimmed || EMAIL_REGEX.test(trimmed);
}
