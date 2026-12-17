import { PRIVACY_LIMITS } from '../../../shared/privacy/types';

export type ListValidation = { ok: true; text: string } | { ok: false; reason: string };

const ACCEPTED_TYPES = /^(text\/[a-z0-9.+-]+|application\/octet-stream|binary\/octet-stream)$/i;

/**
 * Checks downloaded bytes BEFORE they reach the rule parser: bounded size, text only (no NUL / control bytes,
 * valid UTF-8), not an HTML error page, plausible content type. Rule-level validation (error tolerance, invalid
 * ratio) happens after parsing in FilterListService. Pure.
 */
export function validateListBytes(bytes: Uint8Array, contentType: string | null, maxBytes: number = PRIVACY_LIMITS.maxListBytes): ListValidation {
  if (bytes.byteLength === 0) return { ok: false, reason: 'The list is empty' };
  if (bytes.byteLength > maxBytes) return { ok: false, reason: `The list is larger than ${Math.round(maxBytes / (1024 * 1024))} MB` };

  if (contentType) {
    const type = contentType.split(';')[0]?.trim() ?? '';
    if (type && !ACCEPTED_TYPES.test(type)) {
      return { ok: false, reason: type === 'text/html' ? 'The server returned a web page, not a filter list' : `Unexpected content type: ${type.slice(0, 40)}` };
    }
    if (type.toLowerCase() === 'text/html') return { ok: false, reason: 'The server returned a web page, not a filter list' };
  }

  let controls = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    if (b === 0) return { ok: false, reason: 'The file is binary, not text' };
    if (b < 32 && b !== 9 && b !== 10 && b !== 13) controls += 1;
  }
  if (controls > 16 && controls / bytes.length > 0.001) return { ok: false, reason: 'The file is binary, not text' };

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, reason: 'The file is not valid UTF-8 text' };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const head = text.slice(0, 2048).toLowerCase();
  if (/^\s*<(!doctype|html|\?xml)/.test(head) || /<(html|head|body)[\s>]/.test(head)) {
    return { ok: false, reason: 'The server returned a web page, not a filter list' };
  }
  return { ok: true, text };
}

/** `! Version: 202612171200` style header, if present. */
export function listVersionOf(text: string): string | null {
  const head = text.slice(0, 4096);
  const m = /^!\s*Version:\s*([^\r\n]{1,64})/im.exec(head);
  return m?.[1]?.trim() || null;
}

/** Validates the user's custom rules text. Returns the text, or why it is refused. */
export function validateCustomRules(text: string): { ok: true; text: string } | { ok: false; reason: string } {
  if (text.length > PRIVACY_LIMITS.maxCustomRulesBytes) return { ok: false, reason: 'Custom rules are too long' };
  if (text.includes('\u0000')) return { ok: false, reason: 'Custom rules must be plain text' };
  if (text.split(/\r\n|\n|\r/).length > PRIVACY_LIMITS.maxCustomRuleLines) return { ok: false, reason: `At most ${PRIVACY_LIMITS.maxCustomRuleLines} lines are allowed` };
  return { ok: true, text };
}
