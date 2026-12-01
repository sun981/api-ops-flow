import type {
  WikiHeaderSpec,
  WikiHttpMethod,
  WikiQueryParamSpec,
} from './types.js';

export const WIKI_SENSITIVE_HEADER_PATTERN =
  /(auth|token|key|secret|password|passwd|cookie|signature|session|csrf|xsrf|credential|jwt)/i;

const BEARER_OR_JWT_VALUE_PATTERN =
  /^(bearer\s+.+|basic\s+.+|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*)$/i;

const BROWSER_NOISE_HEADERS = new Set([
  'accept-encoding',
  'accept-language',
  'cache-control',
  'connection',
  'content-length',
  'dnt',
  'host',
  'origin',
  'pragma',
  'priority',
  'referer',
  'sec-ch-ua',
  'sec-ch-ua-arch',
  'sec-ch-ua-bitness',
  'sec-ch-ua-full-version',
  'sec-ch-ua-full-version-list',
  'sec-ch-ua-mobile',
  'sec-ch-ua-model',
  'sec-ch-ua-platform',
  'sec-ch-ua-platform-version',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'sec-fetch-user',
  'sec-gpc',
  'te',
  'upgrade-insecure-requests',
  'user-agent',
]);

export function isSensitiveWikiHeader(key: string, value = ''): boolean {
  const k = key.trim();
  if (!k) return false;
  if (WIKI_SENSITIVE_HEADER_PATTERN.test(k)) return true;
  if (value && BEARER_OR_JWT_VALUE_PATTERN.test(value.trim())) return true;
  return false;
}

export function maskWikiHeaderSampleValue(key: string, value: string): {
  value: string;
  redacted: boolean;
} {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return { value: '', redacted: false };
  if (trimmed === '<REDACTED_SECRET>' || trimmed === 'Bearer <REDACTED_SECRET>') {
    return { value: trimmed, redacted: false };
  }
  if (!isSensitiveWikiHeader(key, trimmed)) {
    return { value: trimmed, redacted: false };
  }
  if (/^bearer\s+/i.test(trimmed)) {
    return { value: 'Bearer <REDACTED_SECRET>', redacted: true };
  }
  if (/^basic\s+/i.test(trimmed)) {
    return { value: 'Basic <REDACTED_SECRET>', redacted: true };
  }
  return { value: '<REDACTED_SECRET>', redacted: true };
}

export function sanitizeWikiHeaders(headers: WikiHeaderSpec[]): {
  headers: WikiHeaderSpec[];
  redactedKeys: string[];
} {
  const redactedKeys: string[] = [];
  const sanitized = headers
    .filter((h) => h.key && h.key.trim().length > 0)
    .map((h) => {
      const key = h.key.trim();
      const masked = maskWikiHeaderSampleValue(key, h.sampleValue ?? '');
      if (masked.redacted) {
        redactedKeys.push(key);
      }
      return {
        key,
        required: Boolean(h.required),
        description: String(h.description ?? ''),
        sampleValue: masked.value,
      };
    });
  return { headers: sanitized, redactedKeys };
}

export interface ParsedDevToolsSnippet {
  detectedFormat: 'curl_bash' | 'curl_cmd' | 'fetch' | 'http_line' | 'unknown';
  method: WikiHttpMethod;
  url: string;
  baseUrl: string;
  path: string;
  queryParams: WikiQueryParamSpec[];
  headers: WikiHeaderSpec[];
  requestSampleJson: string;
  rawBody: string;
  suggestedTitle: string;
  suggestedSection: string;
  redactedHeaders: string[];
  ignoredNoiseHeaders: string[];
  warnings: string[];
}

function normalizeMethod(raw?: string | null): WikiHttpMethod {
  const upper = String(raw ?? 'GET').trim().toUpperCase();
  const allowed: WikiHttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  return allowed.includes(upper as WikiHttpMethod) ? (upper as WikiHttpMethod) : 'GET';
}

function inferTitleAndSection(method: WikiHttpMethod, pathname: string): {
  title: string;
  section: string;
} {
  const segments = pathname
    .split('/')
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length > 0 &&
        !/^(api|v\d+|rest|internal|admin|public)$/i.test(s) &&
        !/^[0-9a-f-]{8,}$/i.test(s) &&
        !/^\d+$/.test(s)
    );

  const sectionRaw = segments[0] ?? '';
  const section = sectionRaw
    ? sectionRaw
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase())
    : '';

  const tail = segments.slice(-2).join(' / ') || pathname || '/';
  const verbMap: Record<WikiHttpMethod, string> = {
    GET: 'Get',
    POST: 'Create / Run',
    PUT: 'Update',
    PATCH: 'Patch',
    DELETE: 'Delete',
    HEAD: 'Head',
    OPTIONS: 'Options',
  };
  const cleanTail = tail
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  return {
    title: `${verbMap[method]} ${cleanTail}`.trim(),
    section,
  };
}

function splitUrlComponents(rawUrl: string): {
  url: string;
  baseUrl: string;
  path: string;
  queryParams: WikiQueryParamSpec[];
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { url: '', baseUrl: '', path: '/', queryParams: [] };
  }

  try {
    const parsed = new URL(trimmed);
    const queryParams: WikiQueryParamSpec[] = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      const masked = maskWikiHeaderSampleValue(key, value);
      let inferredType: WikiQueryParamSpec['type'] = 'string';
      if (value === 'true' || value === 'false') inferredType = 'boolean';
      else if (value !== '' && !Number.isNaN(Number(value))) inferredType = 'number';
      queryParams.push({
        key,
        required: false,
        type: inferredType,
        description: masked.redacted ? 'Sensitive query parameter (auto-redacted)' : '',
        sampleValue: masked.value,
      });
    }
    return {
      url: trimmed,
      baseUrl: `${parsed.protocol}//${parsed.host}`,
      path: parsed.pathname || '/',
      queryParams,
    };
  } catch {
    // Relative path with optional query string
    const qIdx = trimmed.indexOf('?');
    const pathPart = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
    const queryPart = qIdx >= 0 ? trimmed.slice(qIdx + 1) : '';
    const queryParams: WikiQueryParamSpec[] = [];
    if (queryPart) {
      const params = new URLSearchParams(queryPart);
      for (const [key, value] of params.entries()) {
        const masked = maskWikiHeaderSampleValue(key, value);
        queryParams.push({
          key,
          required: false,
          type: 'string',
          description: '',
          sampleValue: masked.value,
        });
      }
    }
    return {
      url: trimmed,
      baseUrl: '',
      path: pathPart.startsWith('/') ? pathPart : `/${pathPart}`,
      queryParams,
    };
  }
}

function tryFormatJsonBody(rawBody: string): { formatted: string; isJson: boolean } {
  const trimmed = rawBody.trim();
  if (!trimmed) return { formatted: '', isJson: false };
  try {
    const parsed = JSON.parse(trimmed);
    return { formatted: JSON.stringify(parsed, null, 2), isJson: true };
  } catch {
    // Sometimes DevTools fetch body is a double-encoded JSON string
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const unquoted = JSON.parse(trimmed);
        if (typeof unquoted === 'string') {
          const inner = JSON.parse(unquoted);
          return { formatted: JSON.stringify(inner, null, 2), isJson: true };
        }
      } catch {
        // fall through
      }
    }
    return { formatted: trimmed, isJson: false };
  }
}

const CMD_ESCAPABLE_CHARS = new Set([
  '"',
  '\\',
  '[',
  ']',
  '@',
  '{',
  '}',
  '&',
  '|',
  '<',
  '>',
  '%',
  '!',
  '(',
  ')',
  ';',
  ',',
  '=',
]);

function unescapeCmdCurl(raw: string): string {
  // Single-pass Windows cmd unescaper for Chrome "Copy as cURL (cmd)":
  // handles `^\r?\n` continuation, `^^` literal caret, and `^"` / `^\` / `^[` / `^]` / `^@` / `^{` / `^}` etc.
  let out = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '^') {
      const next = raw[i + 1];
      if (next === '\r' && raw[i + 2] === '\n') {
        out += ' ';
        i += 3;
        continue;
      }
      if (next === '\n') {
        out += ' ';
        i += 2;
        continue;
      }
      if (next === '^') {
        out += '^';
        i += 2;
        continue;
      }
      if (next !== undefined && CMD_ESCAPABLE_CHARS.has(next)) {
        out += next;
        i += 2;
        continue;
      }
    }
    out += raw[i];
    i += 1;
  }
  return out;
}

function tokenizeShellCommand(input: string): string[] {
  const normalized = input.replace(/\\\r?\n/g, ' ').trim();
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inDollarSingle = false;
  let hasToken = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (inDollarSingle) {
      if (ch === '\\' && i + 1 < normalized.length) {
        const next = normalized[++i];
        if (next === 'n') current += '\n';
        else if (next === 'r') current += '\r';
        else if (next === 't') current += '\t';
        else current += next;
      } else if (ch === "'") {
        inDollarSingle = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '\\' && i + 1 < normalized.length) {
        const next = normalized[++i];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
        } else if (next === 'n') {
          current += '\n';
        } else if (next === 't') {
          current += '\t';
        } else {
          current += '\\' + next;
        }
      } else if (ch === '"') {
        inDouble = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    if (ch === '$' && normalized[i + 1] === "'") {
      inDollarSingle = true;
      hasToken = true;
      i++;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }

    if (ch === '\\' && i + 1 < normalized.length) {
      current += normalized[++i];
      hasToken = true;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

function finalizeHeaders(rawHeaders: Array<{ key: string; value: string }>): {
  headers: WikiHeaderSpec[];
  redactedHeaders: string[];
  ignoredNoiseHeaders: string[];
} {
  const seen = new Map<string, WikiHeaderSpec>();
  const redactedSet = new Set<string>();
  const ignoredNoiseSet = new Set<string>();

  for (const h of rawHeaders) {
    const key = h.key.trim();
    if (!key) continue;
    const lower = key.toLowerCase();
    if (BROWSER_NOISE_HEADERS.has(lower)) {
      ignoredNoiseSet.add(key);
      continue;
    }
    const masked = maskWikiHeaderSampleValue(key, h.value);
    if (masked.redacted) {
      redactedSet.add(key);
    }
    const isAuthOrContent =
      masked.redacted ||
      lower === 'content-type' ||
      lower === 'accept' ||
      lower.startsWith('x-');

    seen.set(lower, {
      key,
      required: isAuthOrContent,
      description: masked.redacted
        ? 'Sensitive credential header (auto-redacted from DevTools capture — configure in Connection)'
        : '',
      sampleValue: masked.value,
    });
  }

  return {
    headers: Array.from(seen.values()),
    redactedHeaders: Array.from(redactedSet),
    ignoredNoiseHeaders: Array.from(ignoredNoiseSet),
  };
}

function parseCurlSnippet(raw: string): ParsedDevToolsSnippet {
  const isCmd = /\^\r?\n|\^"/.test(raw);
  const cleaned = isCmd ? unescapeCmdCurl(raw) : raw;
  const tokens = tokenizeShellCommand(cleaned);
  const warnings: string[] = [];

  let url = '';
  let explicitMethod: string | null = null;
  let forceGet = false;
  const rawHeaders: Array<{ key: string; value: string }> = [];
  const dataParts: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (i === 0 && /^curl(\.exe)?$/i.test(tok)) continue;

    if (tok === '-X' || tok === '--request') {
      explicitMethod = tokens[++i] ?? null;
      continue;
    }
    if (tok.startsWith('-X') && tok.length > 2) {
      explicitMethod = tok.slice(2);
      continue;
    }
    if (tok === '-G' || tok === '--get') {
      forceGet = true;
      continue;
    }
    if (tok === '--url') {
      url = tokens[++i] ?? url;
      continue;
    }
    if (tok === '-H' || tok === '--header') {
      const hdr = tokens[++i] ?? '';
      const sep = hdr.indexOf(':');
      if (sep > 0) {
        rawHeaders.push({
          key: hdr.slice(0, sep).trim(),
          value: hdr.slice(sep + 1).trim(),
        });
      }
      continue;
    }
    if (tok === '-b' || tok === '--cookie') {
      const val = tokens[++i] ?? '';
      rawHeaders.push({ key: 'Cookie', value: val || '<REDACTED_SECRET>' });
      continue;
    }
    if (tok === '-u' || tok === '--user') {
      const val = tokens[++i] ?? '';
      rawHeaders.push({ key: 'Authorization', value: `Basic ${val}` });
      continue;
    }
    if (
      tok === '-d' ||
      tok === '--data' ||
      tok === '--data-raw' ||
      tok === '--data-binary' ||
      tok === '--data-ascii' ||
      tok === '--data-urlencode' ||
      tok === '--json'
    ) {
      if (tok === '--json') {
        rawHeaders.push({ key: 'Content-Type', value: 'application/json' });
      }
      const val = tokens[++i] ?? '';
      if (val) dataParts.push(val);
      continue;
    }
    if (tok.startsWith('--data-raw=')) {
      dataParts.push(tok.slice('--data-raw='.length));
      continue;
    }
    if (tok.startsWith('--data=')) {
      dataParts.push(tok.slice('--data='.length));
      continue;
    }
    if (tok.startsWith('-')) {
      // Skip known flags that take one argument
      if (
        ['-o', '--output', '-A', '--user-agent', '-e', '--referer', '-F', '--form', '--connect-timeout', '-m', '--max-time'].includes(
          tok
        )
      ) {
        if (tok === '-F' || tok === '--form') {
          const val = tokens[++i] ?? '';
          if (val) dataParts.push(val);
        } else {
          i++;
        }
      }
      continue;
    }

    if (!url && (/^https?:\/\//i.test(tok) || tok.startsWith('/'))) {
      url = tok;
    }
  }

  const rawBody = dataParts.join('&');
  const method = forceGet
    ? 'GET'
    : explicitMethod
      ? normalizeMethod(explicitMethod)
      : rawBody
        ? 'POST'
        : 'GET';

  const urlParts = splitUrlComponents(url);
  const headerResult = finalizeHeaders(rawHeaders);
  const bodyFormatted = tryFormatJsonBody(rawBody);
  const inferred = inferTitleAndSection(method, urlParts.path);

  if (!urlParts.url) {
    warnings.push('Could not detect a URL from the cURL command.');
  }
  if (rawBody && !bodyFormatted.isJson) {
    warnings.push('Request body is not valid JSON; kept raw payload text.');
  }

  return {
    detectedFormat: isCmd ? 'curl_cmd' : 'curl_bash',
    method,
    url: urlParts.url,
    baseUrl: urlParts.baseUrl,
    path: urlParts.path,
    queryParams: urlParts.queryParams,
    headers: headerResult.headers,
    requestSampleJson: bodyFormatted.formatted,
    rawBody,
    suggestedTitle: inferred.title,
    suggestedSection: inferred.section,
    redactedHeaders: headerResult.redactedHeaders,
    ignoredNoiseHeaders: headerResult.ignoredNoiseHeaders,
    warnings,
  };
}

function extractBalancedBraces(src: string, openIndex: number): string | null {
  let depth = 0;
  let inQuote: '"' | "'" | '`' | null = null;
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    if (inQuote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inQuote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(openIndex, i + 1);
    }
  }
  return null;
}

function tryParseJsObjectLiteral(objSrc: string): Record<string, unknown> | null {
  // Chrome DevTools "Copy as fetch" outputs near-JSON object literal (sometimes with trailing commas or unquoted keys)
  try {
    return JSON.parse(objSrc) as Record<string, unknown>;
  } catch {
    // Strip trailing commas before } or ] and quote unquoted identifier keys
    const cleaned = objSrc
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$-]*)(\s*:)/g, '$1"$2"$3');
    try {
      return JSON.parse(cleaned) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

function parseFetchSnippet(raw: string): ParsedDevToolsSnippet {
  const warnings: string[] = [];
  const urlMatch = raw.match(/fetch\s*\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1/);
  const url = urlMatch ? urlMatch[2].replace(/\\(["'`\\])/g, '$1') : '';

  let methodRaw = 'GET';
  const rawHeaders: Array<{ key: string; value: string }> = [];
  let rawBody = '';

  const afterUrlIdx = urlMatch ? (urlMatch.index ?? 0) + urlMatch[0].length : 0;
  const braceIdx = raw.indexOf('{', afterUrlIdx);
  if (braceIdx >= 0) {
    const objLiteral = extractBalancedBraces(raw, braceIdx);
    if (objLiteral) {
      const parsed = tryParseJsObjectLiteral(objLiteral);
      if (parsed) {
        if (typeof parsed.method === 'string') methodRaw = parsed.method;
        if (parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)) {
          for (const [k, v] of Object.entries(parsed.headers as Record<string, unknown>)) {
            rawHeaders.push({ key: k, value: String(v ?? '') });
          }
        }
        if (typeof parsed.body === 'string') {
          rawBody = parsed.body;
        } else if (parsed.body && typeof parsed.body === 'object') {
          rawBody = JSON.stringify(parsed.body, null, 2);
        }
      } else {
        // Regex fallback when fetch options contain JS expressions (e.g. JSON.stringify(...))
        const methodMatch = objLiteral.match(/["']?method["']?\s*:\s*["']([A-Za-z]+)["']/i);
        if (methodMatch) methodRaw = methodMatch[1];

        const headersKeyIdx = objLiteral.search(/["']?headers["']?\s*:\s*\{/i);
        if (headersKeyIdx >= 0) {
          const hBrace = objLiteral.indexOf('{', headersKeyIdx);
          const hObj = hBrace >= 0 ? extractBalancedBraces(objLiteral, hBrace) : null;
          const hParsed = hObj ? tryParseJsObjectLiteral(hObj) : null;
          if (hParsed) {
            for (const [k, v] of Object.entries(hParsed)) {
              rawHeaders.push({ key: k, value: String(v ?? '') });
            }
          }
        }

        const bodyMatch = objLiteral.match(/["']?body["']?\s*:\s*"((?:\\.|[^"\\])*)"/);
        if (bodyMatch) {
          try {
            rawBody = JSON.parse(`"${bodyMatch[1]}"`);
          } catch {
            rawBody = bodyMatch[1];
          }
        } else {
          warnings.push('Fetch options contained dynamic JS expressions; please verify request body.');
        }
      }
    }
  }

  const method = normalizeMethod(methodRaw || (rawBody ? 'POST' : 'GET'));
  const urlParts = splitUrlComponents(url);
  const headerResult = finalizeHeaders(rawHeaders);
  const bodyFormatted = tryFormatJsonBody(rawBody);
  const inferred = inferTitleAndSection(method, urlParts.path);

  return {
    detectedFormat: 'fetch',
    method,
    url: urlParts.url,
    baseUrl: urlParts.baseUrl,
    path: urlParts.path,
    queryParams: urlParts.queryParams,
    headers: headerResult.headers,
    requestSampleJson: bodyFormatted.formatted,
    rawBody,
    suggestedTitle: inferred.title,
    suggestedSection: inferred.section,
    redactedHeaders: headerResult.redactedHeaders,
    ignoredNoiseHeaders: headerResult.ignoredNoiseHeaders,
    warnings,
  };
}

export function parseDevToolsSnippet(rawInput: string): ParsedDevToolsSnippet {
  const raw = String(rawInput ?? '').trim();
  if (!raw) {
    return {
      detectedFormat: 'unknown',
      method: 'GET',
      url: '',
      baseUrl: '',
      path: '/',
      queryParams: [],
      headers: [],
      requestSampleJson: '',
      rawBody: '',
      suggestedTitle: 'New Endpoint',
      suggestedSection: '',
      redactedHeaders: [],
      ignoredNoiseHeaders: [],
      warnings: ['Empty snippet'],
    };
  }

  if (/^\s*(await\s+)?fetch\s*\(/i.test(raw)) {
    return parseFetchSnippet(raw);
  }

  if (/^\s*curl(\.exe)?\b/i.test(raw)) {
    return parseCurlSnippet(raw);
  }

  // Fallback: "POST https://..." or plain URL
  const lineMatch = raw.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)/i);
  if (lineMatch) {
    const method = normalizeMethod(lineMatch[1]);
    const urlParts = splitUrlComponents(lineMatch[2]);
    const inferred = inferTitleAndSection(method, urlParts.path);
    return {
      detectedFormat: 'http_line',
      method,
      url: urlParts.url,
      baseUrl: urlParts.baseUrl,
      path: urlParts.path,
      queryParams: urlParts.queryParams,
      headers: [],
      requestSampleJson: '',
      rawBody: '',
      suggestedTitle: inferred.title,
      suggestedSection: inferred.section,
      redactedHeaders: [],
      ignoredNoiseHeaders: [],
      warnings: [],
    };
  }

  if (/^https?:\/\//i.test(raw) || raw.startsWith('/')) {
    const urlParts = splitUrlComponents(raw.split(/\s+/)[0]);
    const inferred = inferTitleAndSection('GET', urlParts.path);
    return {
      detectedFormat: 'http_line',
      method: 'GET',
      url: urlParts.url,
      baseUrl: urlParts.baseUrl,
      path: urlParts.path,
      queryParams: urlParts.queryParams,
      headers: [],
      requestSampleJson: '',
      rawBody: '',
      suggestedTitle: inferred.title,
      suggestedSection: inferred.section,
      redactedHeaders: [],
      ignoredNoiseHeaders: [],
      warnings: [],
    };
  }

  return {
    detectedFormat: 'unknown',
    method: 'GET',
    url: '',
    baseUrl: '',
    path: '/',
    queryParams: [],
    headers: [],
    requestSampleJson: '',
    rawBody: '',
    suggestedTitle: 'New Endpoint',
    suggestedSection: '',
    redactedHeaders: [],
    ignoredNoiseHeaders: [],
    warnings: ['Unrecognized format. Paste "Copy as cURL" or "Copy as fetch" from browser DevTools.'],
  };
}
