/**
 * Anchored HTTP status code extractor for server error handling.
 * Prevents arbitrary domain numbers inside error text (e.g. "Table 401" or "(4010 -> 1000)")
 * from being misclassified as HTTP 401/403/404/409/etc.
 */
const LEADING_HTTP_STATUS_RE = /^HTTP\s+(400|401|403|404|409|413|415|422|423|429|503)\b/;

export function extractHttpStatusCodeFromErrorMessage(message: string): number {
  const match = LEADING_HTTP_STATUS_RE.exec(message.trim());
  return match ? Number(match[1]) : 400;
}
