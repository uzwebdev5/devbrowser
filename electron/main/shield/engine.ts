import { FiltersEngine, Request, parseFilters, type NetworkFilter } from '@ghostery/adblocker';
import { PRIVACY_LIMITS, type BlockCategory } from '../../../shared/privacy/types';

/**
 * Thin wrapper around @ghostery/adblocker (core package; D3 option C). All list content is DATA: it is parsed into
 * network-filter objects and matched against URLs, never evaluated. Cosmetic filters, scriptlets, `$redirect`
 * resources and preprocessor directives (`!#include`) are switched off, so a list can only ever answer
 * "block this request or not".
 */
export const ENGINE_CONFIG = {
  loadCosmeticFilters: false,
  loadPreprocessors: false,
  loadCSPFilters: false,
  loadExtendedSelectors: false,
  loadGenericCosmeticsFilters: false,
  enableHtmlFiltering: false,
  enableCompression: false,
  enableInMemoryCache: true,
  debug: false,
} as const;

export interface CompiledList {
  engine: FiltersEngine;
  /** Network rules loaded into the engine. */
  ruleCount: number;
  /** Lines that looked like rules but could not be used (bad syntax, unknown options, hostile patterns, too long). */
  invalidCount: number;
  /** Cosmetic / scriptlet / HTML-filter rules: recognised and intentionally not loaded. */
  ignoredCount: number;
}

const COSMETIC_MARKERS = ['##', '#@#', '#?#', '#$#', '#%#', '#@$#', '#@?#', '#@%#', '$$'];
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * Heuristic for regex rules that could take exponential time (nested quantifiers, huge patterns). A rule is a
 * regex rule when its pattern part is wrapped in slashes: `/.../` optionally followed by `$options`.
 */
export function isRiskyRegexRule(line: string): boolean {
  const body = line.startsWith('@@') ? line.slice(2) : line;
  if (!body.startsWith('/')) return false;
  const close = body.lastIndexOf('/');
  if (close <= 0) return false;
  const pattern = body.slice(1, close);
  // `/ads/banner/` style path rules are plain substrings: only treat as regex when it uses regex syntax.
  if (!/[\\^$.*+?()[\]{}|]/.test(pattern)) return false;
  if (pattern.length > 256) return true;
  // Nested quantifiers: a group containing a quantifier that is itself quantified, e.g. (a+)+, (a*)*, (a|b+)*, (.+)+
  if (/\([^)]*[+*][^)]*\)\s*[+*{]/.test(pattern)) return true;
  // Quantifier directly after a group with alternation of overlapping branches is also risky: (a|a)+
  if (/\(([^)|]+)\|\1\)\s*[+*{]/.test(pattern)) return true;
  // Back-references can be exponential too.
  if (/\\[1-9]/.test(pattern)) return true;
  return false;
}

export interface SanitizeResult {
  kept: string[];
  invalid: { line: number; text: string; reason: string }[];
  ignored: number;
}

/** First pass over raw list text: drops comments/cosmetics/hostile lines before the real parser sees them. */
export function sanitizeRuleLines(text: string, maxLineLength: number = PRIVACY_LIMITS.maxRuleLineLength): SanitizeResult {
  const kept: string[] = [];
  const invalid: SanitizeResult['invalid'] = [];
  let ignored = 0;
  const lines = text.split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (line === '' || line.startsWith('!') || (line.startsWith('[') && line.endsWith(']'))) continue;
    if (line.length > maxLineLength) {
      invalid.push({ line: i + 1, text: `${line.slice(0, 60)}...`, reason: 'Rule is too long' });
      continue;
    }
    if (CONTROL.test(line)) {
      invalid.push({ line: i + 1, text: line.slice(0, 80), reason: 'Rule contains control characters' });
      continue;
    }
    if (COSMETIC_MARKERS.some((m) => line.includes(m))) {
      ignored += 1;
      continue;
    }
    if (isRiskyRegexRule(line)) {
      invalid.push({ line: i + 1, text: line.slice(0, 80), reason: 'Regular expression is too complex' });
      continue;
    }
    kept.push(line);
  }
  return { kept, invalid, ignored };
}

/** Parses list text into an engine. Never throws for bad rules: they are counted and skipped. */
export function compileRules(text: string): CompiledList & { invalidRules: SanitizeResult['invalid'] } {
  const san = sanitizeRuleLines(text);
  const parsed = parseFilters(san.kept.join('\n'), ENGINE_CONFIG);
  const invalidRules = [...san.invalid];
  // notSupportedFilters.lineNumber counts lines of the kept text; map it back for display only.
  for (const f of parsed.notSupportedFilters) invalidRules.push({ line: f.lineNumber + 1, text: f.filter.slice(0, 80), reason: 'Unsupported or invalid rule' });
  const engine = new FiltersEngine({ networkFilters: parsed.networkFilters, config: ENGINE_CONFIG });
  return {
    engine,
    ruleCount: parsed.networkFilters.length,
    invalidCount: san.invalid.length + parsed.notSupportedFilters.length,
    ignoredCount: san.ignored + parsed.cosmeticFilters.length,
    invalidRules,
  };
}

export const ENGINE_FORMAT = 'v1';

export function serializeEngine(engine: FiltersEngine): Uint8Array {
  return engine.serialize();
}

/** Returns null when the bytes are corrupt or were written by an incompatible engine version (rebuild from text). */
export function deserializeEngine(bytes: Uint8Array): FiltersEngine | null {
  try {
    return FiltersEngine.deserialize(bytes);
  } catch {
    return null;
  }
}

export { FiltersEngine };

// ---------------------------------------------------------------------------------------------------------------

export interface MatchInput {
  url: string;
  /** URL of the top-level page that issued the request (for third-party and $domain rules). */
  sourceUrl: string;
  /** Electron resourceType: script, image, xhr, ... */
  type: string;
}

export interface MatchResult {
  blocked: boolean;
  category?: BlockCategory;
  listId?: string;
}

interface Entry {
  id: string;
  category: BlockCategory;
  engine: FiltersEngine;
  rules: number;
}

/**
 * Combines the enabled lists + the user's custom rules. Evaluation:
 *   1. any matching rule marked `$important` blocks;
 *   2. otherwise any exception (`@@`) in ANY list allows (user rules included);
 *   3. otherwise the first list that matches blocks, and its category is the reported one.
 * An engine that throws on a request is treated as "no match" (a broken rule must never break browsing).
 */
export class ShieldMatcher {
  private entries: Entry[] = [];
  private custom: Entry | null = null;

  setList(id: string, category: BlockCategory, engine: FiltersEngine, rules: number): void {
    const next = this.entries.filter((e) => e.id !== id);
    next.push({ id, category, engine, rules });
    this.entries = next;
  }

  removeList(id: string): void {
    this.entries = this.entries.filter((e) => e.id !== id);
  }

  setCustom(engine: FiltersEngine | null, rules = 0): void {
    this.custom = engine ? { id: 'custom-rules', category: 'custom', engine, rules } : null;
  }

  get activeRules(): number {
    return this.entries.reduce((n, e) => n + e.rules, 0) + (this.custom?.rules ?? 0);
  }

  listIds(): string[] {
    return this.entries.map((e) => e.id);
  }

  match(input: MatchInput): MatchResult {
    let request: Request;
    try {
      request = Request.fromRawDetails({ url: input.url, sourceUrl: input.sourceUrl, type: input.type as never });
    } catch {
      return { blocked: false };
    }
    let first: Entry | null = null;
    const all = this.custom ? [this.custom, ...this.entries] : this.entries;
    for (const entry of all) {
      let res: ReturnType<FiltersEngine['match']>;
      try {
        res = entry.engine.match(request);
      } catch {
        continue;
      }
      if (res.match) {
        const important = (res.filter as NetworkFilter | undefined)?.isImportant() ?? false;
        if (important) return { blocked: true, category: entry.category, listId: entry.id };
        first ??= entry;
      }
    }
    if (!first) return { blocked: false };
    // Exceptions are looked up in every list (an EasyList `@@` rule can allow what EasyPrivacy blocks). This runs
    // only for requests that would be blocked, so it stays off the hot path.
    for (const entry of all) {
      try {
        for (const f of entry.engine.matchAll(request)) {
          if (f.isException() && !f.isElemHide() && !f.isGenericHide() && !f.isSpecificHide() && !f.isCSP() && !f.isBadFilter()) {
            return { blocked: false };
          }
        }
      } catch {
        /* ignore a broken engine */
      }
    }
    return { blocked: true, category: first.category, listId: first.id };
  }
}
