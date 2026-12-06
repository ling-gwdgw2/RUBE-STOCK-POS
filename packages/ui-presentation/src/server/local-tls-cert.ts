/**
 * RUBE-STOCK-POS v3.1.1 Zero-Dependency Local Self-Signed X.509 v3 TLS Generator (`local-tls-cert.ts`)
 *
 * Uses ONLY Node.js built-in `node:crypto` (ECDSA P-256 + SHA-256) to emit a valid X.509 v3
 * certificate with Subject Alternative Names (SAN: localhost + 127.0.0.1 + store LAN IPv4s).
 *
 * Why: Mobile browsers (iOS Safari & Android Chrome) require a Secure Context (HTTPS) to unlock
 * live continuous camera streaming (`navigator.mediaDevices.getUserMedia`) over store Wi-Fi LAN.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';

export interface LocalTlsCertificateBundle {
  keyPem: string;
  certPem: string;
  fingerprintSha256: string;
  sanIps: string[];
  sanDnsNames?: string[] | undefined;
  notBeforeIso?: string | undefined;
  notAfterIso: string;
  certSchemaVersion?: number | undefined;
}

const CURRENT_CERT_SCHEMA_VERSION = 2;

// ============================================================================
// Minimal ASN.1 DER Encoder (RFC 5280 X.509 v3)
// ============================================================================

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(items: Buffer[]): Buffer {
  return derWrap(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derWrap(0x31, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  // Strip redundant leading 0x00 bytes, then prepend 0x00 if high bit is set (positive int)
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0x00) {
    start += 1;
  }
  let trimmed = bytes.subarray(start);
  if ((trimmed[0]! & 0x80) !== 0) {
    trimmed = Buffer.concat([Buffer.from([0x00]), trimmed]);
  }
  return derWrap(0x02, trimmed);
}

function derSmallInt(value: number): Buffer {
  if (value === 0) return derWrap(0x02, Buffer.from([0x00]));
  const out: number[] = [];
  let n = value;
  while (n > 0) {
    out.unshift(n & 0xff);
    n >>= 8;
  }
  return derInteger(Buffer.from(out));
}

function derBitString(content: Buffer, unusedBits = 0): Buffer {
  return derWrap(0x03, Buffer.concat([Buffer.from([unusedBits]), content]));
}

function derOctetString(content: Buffer): Buffer {
  return derWrap(0x04, content);
}

function derOid(dotted: string): Buffer {
  const parts = dotted.split('.').map((p) => Number(p));
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i += 1) {
    const val = parts[i]!;
    if (val < 128) {
      out.push(val);
    } else {
      const enc: number[] = [val & 0x7f];
      let v = val >> 7;
      while (v > 0) {
        enc.unshift((v & 0x7f) | 0x80);
        v >>= 7;
      }
      out.push(...enc);
    }
  }
  return derWrap(0x06, Buffer.from(out));
}

function derUtf8String(text: string): Buffer {
  return derWrap(0x0c, Buffer.from(text, 'utf8'));
}

function derContext(tagNum: number, content: Buffer, constructed = true): Buffer {
  const tag = (constructed ? 0xa0 : 0x80) | tagNum;
  return derWrap(tag, content);
}

function derUtcTime(date: Date): Buffer {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const yy = pad2(date.getUTCFullYear() % 100);
  const mm = pad2(date.getUTCMonth() + 1);
  const dd = pad2(date.getUTCDate());
  const hh = pad2(date.getUTCHours());
  const mi = pad2(date.getUTCMinutes());
  const ss = pad2(date.getUTCSeconds());
  return derWrap(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function derName(cn: string, org: string): Buffer {
  const rdnOrg = derSet([derSequence([derOid('2.5.4.10'), derUtf8String(org)])]);
  const rdnCn = derSet([derSequence([derOid('2.5.4.3'), derUtf8String(cn)])]);
  return derSequence([rdnOrg, rdnCn]);
}

function parseIpv4Bytes(ip: string): Buffer | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return Buffer.from(nums);
}

function parseIpv6Bytes(ip: string): Buffer | null {
  let clean = ip.trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  if (!clean || clean.includes('%') || !net.isIPv6(clean)) return null;

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const parseSegmentList = (seg: string): number[] | null => {
    if (!seg) return [];
    const tokens = seg.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Bytes(tok);
        if (!v4) return null;
        out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSegmentList(halves[0]!);
  const right = halves.length === 2 ? parseSegmentList(halves[1]!) : [];
  if (!left || !right) return null;

  let words: number[];
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    words = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    words = left;
  }

  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) {
    out.writeUInt16BE(words[i]!, i * 2);
  }
  return out;
}

function parseIpAddressBytes(ip: string): { normalized: string; bytes: Buffer } | null {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  const v4 = parseIpv4Bytes(clean);
  if (v4) return { normalized: clean, bytes: v4 };
  const v6 = parseIpv6Bytes(clean);
  if (v6) return { normalized: clean.toLowerCase(), bytes: v6 };
  return null;
}

function derExtension(oid: string, critical: boolean, valueDer: Buffer): Buffer {
  const items: Buffer[] = [derOid(oid)];
  if (critical) {
    items.push(derWrap(0x01, Buffer.from([0xff])));
  }
  items.push(derOctetString(valueDer));
  return derSequence(items);
}

function formatPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function sanitizeDnsHostname(raw: string): string | null {
  const host = String(raw ?? '').trim().toLowerCase().replace(/\.+$/, '');
  if (!host || host.length > 253) return null;
  if (parseIpAddressBytes(host) !== null) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)) {
    return null;
  }
  return host;
}

function atomicWriteFileWindowsSafe(targetPath: string, content: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.part`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        lastErr = err;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
          throw err;
        }
        // Short synchronous backoff for Windows AV/Defender file handle contention
        const waitUntil = Date.now() + 15 * (attempt + 1);
        while (Date.now() < waitUntil) {
          // spin briefly
        }
      }
    }
    throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function generateLocalSelfSignedTlsCert(options: {
  lanIpv4s: readonly string[];
  dnsNames?: readonly string[] | undefined;
  commonName?: string;
  validityDays?: number;
}): LocalTlsCertificateBundle {
  // Cap at 395 days so Apple iOS/macOS (398-day max) and Chromium TLS policies accept the leaf cert.
  const validityDays = Math.max(30, Math.min(395, Math.trunc(options.validityDays ?? 365)));
  const sanIpMap = new Map<string, Buffer>();
  const loopback = parseIpAddressBytes('127.0.0.1');
  if (loopback) sanIpMap.set(loopback.normalized, loopback.bytes);
  for (const rawIp of options.lanIpv4s) {
    const parsed = parseIpAddressBytes(rawIp);
    if (parsed) sanIpMap.set(parsed.normalized, parsed.bytes);
  }
  const sanIps = Array.from(sanIpMap.keys()).sort();
  const sanDnsNames = Array.from(
    new Set([
      'localhost',
      'rubepos.local',
      ...(options.dnsNames ?? [])
        .map((d) => sanitizeDnsHostname(d))
        .filter((d): d is string => d !== null),
    ])
  ).sort();

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });

  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

  // ecdsa-with-SHA256 OID: 1.2.840.10045.4.3.2
  const sigAlg = derSequence([derOid('1.2.840.10045.4.3.2')]);

  const now = new Date();
  const notBefore = new Date(now.getTime() - 5 * 60 * 1000);
  const notAfter = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000);

  const serialBytes = crypto.randomBytes(16);
  serialBytes[0] = serialBytes[0]! & 0x7f; // positive serial number
  if (serialBytes[0] === 0) serialBytes[0] = 1;

  const subject = derName(options.commonName ?? 'RUBE POS Local Staff Scanner', 'RUBE-STOCK-POS');

  // Extensions:
  // 1. Basic Constraints (2.5.29.19): CA=FALSE
  const extBasicConstraints = derExtension('2.5.29.19', true, derSequence([]));
  // 2. Key Usage (2.5.29.15): RFC 5480 ECDSA P-256 = digitalSignature ONLY (bit 0 = 0x80, 7 unused bits)
  const extKeyUsage = derExtension('2.5.29.15', true, derBitString(Buffer.from([0x80]), 7));
  // 3. Extended Key Usage (2.5.29.37): serverAuth (1.3.6.1.5.5.7.3.1)
  const extEku = derExtension('2.5.29.37', false, derSequence([derOid('1.3.6.1.5.5.7.3.1')]));
  // 4. Subject Alternative Name (2.5.29.17): dNSName (tag 2) + iPAddress (tag 7: 4B IPv4 / 16B IPv6)
  const sanEntries: Buffer[] = sanDnsNames.map((dns) =>
    derContext(2, Buffer.from(dns, 'ascii'), false)
  );
  for (const ip of sanIps) {
    const ipBytes = sanIpMap.get(ip);
    if (ipBytes) {
      sanEntries.push(derContext(7, ipBytes, false));
    }
  }
  const extSan = derExtension('2.5.29.17', false, derSequence(sanEntries));

  const tbsCertificate = derSequence([
    derContext(0, derSmallInt(2), true), // version v3 (2)
    derInteger(serialBytes),
    sigAlg,
    subject, // issuer == subject (self-signed)
    derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]),
    subject,
    spkiDer,
    derContext(3, derSequence([extBasicConstraints, extKeyUsage, extEku, extSan]), true),
  ]);

  const signatureDer = crypto.sign('sha256', tbsCertificate, privateKey);
  const fullCertDer = derSequence([tbsCertificate, sigAlg, derBitString(signatureDer, 0)]);
  const certPem = formatPem('CERTIFICATE', fullCertDer);
  const fingerprintSha256 = crypto
    .createHash('sha256')
    .update(fullCertDer)
    .digest('hex')
    .toUpperCase()
    .match(/.{1,2}/g)!
    .join(':');

  return {
    keyPem,
    certPem,
    fingerprintSha256,
    sanIps,
    sanDnsNames,
    notBeforeIso: notBefore.toISOString(),
    notAfterIso: notAfter.toISOString(),
    certSchemaVersion: CURRENT_CERT_SCHEMA_VERSION,
  };
}

/**
 * Loads or generates & persists the Local HTTPS TLS certificate bundle for the store's LAN IPs & DNS names.
 * Automatically regenerates if LAN IPs/DNS names changed, schema upgraded, clock rolled back,
 * or certificate expires within 14 days.
 */
export function ensurePersistedLocalTlsCert(
  certFilePath: string,
  lanIpv4s: readonly string[],
  extraDnsNames: readonly string[] = []
): LocalTlsCertificateBundle {
  const desiredIpSet = new Set<string>(['127.0.0.1']);
  for (const rawIp of lanIpv4s) {
    const parsed = parseIpAddressBytes(rawIp);
    if (parsed) desiredIpSet.add(parsed.normalized);
  }
  const desiredIps = Array.from(desiredIpSet).sort();
  const desiredDns = Array.from(
    new Set([
      'localhost',
      'rubepos.local',
      ...extraDnsNames
        .map((d) => sanitizeDnsHostname(d))
        .filter((d): d is string => d !== null),
    ])
  ).sort();

  try {
    if (fs.existsSync(certFilePath)) {
      const parsed = JSON.parse(fs.readFileSync(certFilePath, 'utf8')) as Partial<LocalTlsCertificateBundle>;
      const savedIps = Array.isArray(parsed.sanIps) ? [...parsed.sanIps].sort() : [];
      const savedDns = Array.isArray(parsed.sanDnsNames)
        ? [...parsed.sanDnsNames].sort()
        : ['localhost', 'rubepos.local'];
      const nowMs = Date.now();
      const notBeforeMs = parsed.notBeforeIso ? Date.parse(parsed.notBeforeIso) : Number.NaN;
      const expiryMs = parsed.notAfterIso ? Date.parse(parsed.notAfterIso) : 0;
      const ipsMatch =
        savedIps.length === desiredIps.length &&
        savedIps.every((ip, idx) => ip === desiredIps[idx]);
      const dnsMatch =
        savedDns.length === desiredDns.length &&
        savedDns.every((dns, idx) => dns === desiredDns[idx]);
      const notBeforeValid = Number.isFinite(notBeforeMs) && notBeforeMs <= nowMs + 5 * 60 * 1000;
      const lifespanValid =
        Number.isFinite(notBeforeMs) && expiryMs - notBeforeMs <= 396 * 24 * 60 * 60 * 1000;
      const validEnough = expiryMs > nowMs + 14 * 24 * 60 * 60 * 1000;
      const schemaMatches = parsed.certSchemaVersion === CURRENT_CERT_SCHEMA_VERSION;
      if (
        schemaMatches &&
        ipsMatch &&
        dnsMatch &&
        notBeforeValid &&
        lifespanValid &&
        validEnough &&
        typeof parsed.keyPem === 'string' &&
        typeof parsed.certPem === 'string' &&
        typeof parsed.fingerprintSha256 === 'string'
      ) {
        return {
          keyPem: parsed.keyPem,
          certPem: parsed.certPem,
          fingerprintSha256: parsed.fingerprintSha256,
          sanIps: savedIps,
          sanDnsNames: savedDns,
          notBeforeIso: parsed.notBeforeIso!,
          notAfterIso: parsed.notAfterIso!,
          certSchemaVersion: CURRENT_CERT_SCHEMA_VERSION,
        };
      }
    }
  } catch {
    // Regenerate cleanly if corrupt
  }

  const generated = generateLocalSelfSignedTlsCert({
    lanIpv4s: desiredIps,
    dnsNames: desiredDns,
  });
  try {
    atomicWriteFileWindowsSafe(certFilePath, JSON.stringify(generated, null, 2));
  } catch {
    // Non-fatal in ephemeral / in-memory test paths
  }
  return generated;
}
