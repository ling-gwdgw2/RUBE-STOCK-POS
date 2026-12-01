/**
 * RUBE-STOCK-POS v3.1 Offline Ed25519 Release Keygen & Manifest Signer (`scripts/sign-release-manifest.ts`)
 *
 * Security Model:
 * - The Ed25519 Private Key lives strictly OFFLINE on the release engineer's machine (never committed to git,
 *   never uploaded to Firebase Hosting or Cloud Functions).
 * - Only the Ed25519 Public Key is embedded inside `auto-update-service.ts` on POS terminals.
 * - Even if Firebase Hosting or a CDN account were compromised, an attacker cannot forge a valid `latest.json`
 *   signature without the offline Ed25519 private key.
 *
 * CLI Usage:
 *   npm run release:keygen -- --out-dir "C:\secure-keys\rube-pos-release"
 *   npm run release:sign -- --installer "dist-installer\RubeStockPOS_3.1.1_x64_Setup.exe" \
 *     --version "3.1.2" --download-url "https://rubepos.com/releases/RubeStockPOS_3.1.2_x64_Setup.exe" \
 *     --private-key "C:\secure-keys\rube-pos-release\rube-release-ed25519.private.pem" \
 *     --out "apps\web-portal\public\releases\latest.json"
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalizeReleaseManifestForSigning,
  parseSemverTriplet,
  type SignedReleaseManifestDto,
  type SignedReleaseNotesDto,
  type UnsignedReleaseManifestDto,
} from '../packages/shared-contracts/src/cloud-companion.ts';

export interface Ed25519ReleaseKeypair {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

export function generateEd25519ReleaseKeypair(keyId?: string): Ed25519ReleaseKeypair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const fingerprint = createHash('sha256').update(publicKey, 'utf8').digest('hex').slice(0, 12);
  return {
    keyId: keyId?.trim() || `rube-ed25519-${fingerprint}`,
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
  };
}

export function signReleaseManifest(
  unsignedManifest: UnsignedReleaseManifestDto,
  privateKeyPem: string
): SignedReleaseManifestDto {
  if (!parseSemverTriplet(unsignedManifest.version)) {
    throw new Error(`Invalid semantic version for release manifest: "${unsignedManifest.version}"`);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(unsignedManifest.sha256Hex)) {
    throw new Error('Release manifest sha256Hex must be a 64-character hex string');
  }
  const normalizedUnsigned: UnsignedReleaseManifestDto = {
    ...unsignedManifest,
    sha256Hex: unsignedManifest.sha256Hex.toLowerCase(),
  };
  const canonicalJson = canonicalizeReleaseManifestForSigning(normalizedUnsigned);
  const privateKeyObj = createPrivateKey(privateKeyPem);
  const signatureBytes = cryptoSign(null, Buffer.from(canonicalJson, 'utf8'), privateKeyObj);

  return {
    ...normalizedUnsigned,
    ed25519SignatureBase64: signatureBytes.toString('base64'),
  };
}

export function verifySignedReleaseManifest(
  manifest: SignedReleaseManifestDto,
  publicKeyPem: string
): boolean {
  try {
    if (!manifest.ed25519SignatureBase64 || typeof manifest.ed25519SignatureBase64 !== 'string') {
      return false;
    }
    const canonicalJson = canonicalizeReleaseManifestForSigning(manifest);
    const sigBytes = Buffer.from(manifest.ed25519SignatureBase64, 'base64');
    if (sigBytes.length !== 64) {
      return false;
    }
    const publicKeyObj = createPublicKey(publicKeyPem);
    return cryptoVerify(null, Buffer.from(canonicalJson, 'utf8'), publicKeyObj, sigBytes);
  } catch {
    return false;
  }
}

export function buildSignedReleaseManifestFromFile(params: {
  installerPath: string;
  version: string;
  downloadUrl: string;
  privateKeyPem: string;
  keyId: string;
  minSchemaVersion?: number;
  releaseNotes?: Partial<SignedReleaseNotesDto>;
  publishedAtIso?: string;
}): SignedReleaseManifestDto {
  const bytes = fs.readFileSync(params.installerPath);
  const sha256Hex = createHash('sha256').update(bytes).digest('hex');

  const unsigned: UnsignedReleaseManifestDto = {
    product: 'RUBE-STOCK-POS',
    version: params.version.trim(),
    downloadUrl: params.downloadUrl.trim(),
    sha256Hex,
    sizeBytes: bytes.byteLength,
    minSchemaVersion: params.minSchemaVersion ?? 1,
    releaseNotes: {
      lo: params.releaseNotes?.lo?.trim() || `ອັບເດດ RUBE-STOCK-POS ເວີຊັນ ${params.version}`,
      th: params.releaseNotes?.th?.trim() || `อัปเดต RUBE-STOCK-POS เวอร์ชัน ${params.version}`,
      en: params.releaseNotes?.en?.trim() || `RUBE-STOCK-POS v${params.version} release update`,
    },
    publishedAtIso: params.publishedAtIso ?? new Date().toISOString(),
    keyId: params.keyId.trim(),
  };

  return signReleaseManifest(unsigned, params.privateKeyPem);
}

function parseCliFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}

function runCli(): void {
  const [, , command, ...rest] = process.argv;
  const flags = parseCliFlags(rest);
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  if (command === 'keygen') {
    const outDirRaw = typeof flags['out-dir'] === 'string' ? flags['out-dir'] : '';
    if (!outDirRaw) {
      throw new Error('Missing --out-dir <external-secure-directory> for keygen');
    }
    const outDir = path.resolve(outDirRaw);
    const isInsideRepo =
      outDir.toLowerCase() === repoRoot.toLowerCase() ||
      outDir.toLowerCase().startsWith(`${repoRoot.toLowerCase()}${path.sep}`);
    if (isInsideRepo && flags['allow-in-repo-test'] !== true) {
      throw new Error(
        `Refusing to write Ed25519 private key inside git repository (${outDir}). Choose an offline directory outside the repo.`
      );
    }

    const pair = generateEd25519ReleaseKeypair(
      typeof flags['key-id'] === 'string' ? flags['key-id'] : undefined
    );
    fs.mkdirSync(outDir, { recursive: true });
    const privPath = path.join(outDir, 'rube-release-ed25519.private.pem');
    const pubPath = path.join(outDir, 'rube-release-ed25519.public.pem');
    const idPath = path.join(outDir, 'rube-release-ed25519.key-id.txt');

    fs.writeFileSync(privPath, pair.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(pubPath, pair.publicKeyPem, { encoding: 'utf8' });
    fs.writeFileSync(idPath, `${pair.keyId}\n`, { encoding: 'utf8' });

    console.log('✅ Generated offline Ed25519 release signing keypair:');
    console.log(`   Key ID      : ${pair.keyId}`);
    console.log(`   Private Key : ${privPath} (KEEP OFFLINE — NEVER COMMIT)`);
    console.log(`   Public Key  : ${pubPath} (Embed in auto-update-service.ts)`);
    return;
  }

  if (command === 'sign') {
    const installerPath = typeof flags['installer'] === 'string' ? path.resolve(flags['installer']) : '';
    const version = typeof flags['version'] === 'string' ? flags['version'] : '';
    const downloadUrl = typeof flags['download-url'] === 'string' ? flags['download-url'] : '';
    const privateKeyPath =
      typeof flags['private-key'] === 'string' ? path.resolve(flags['private-key']) : '';
    const outPath =
      typeof flags['out'] === 'string'
        ? path.resolve(flags['out'])
        : path.join(repoRoot, 'dist-installer', 'latest.json');

    if (!installerPath || !version || !downloadUrl || !privateKeyPath) {
      throw new Error(
        'Usage: sign --installer <Setup.exe> --version <x.y.z> --download-url <https://...> --private-key <key.pem> [--key-id <id>] [--out <latest.json>]'
      );
    }

    const privateKeyPem = fs.readFileSync(privateKeyPath, 'utf8');
    const publicKeyPem = createPublicKey(createPrivateKey(privateKeyPem))
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const defaultKeyId = `rube-ed25519-${createHash('sha256').update(publicKeyPem, 'utf8').digest('hex').slice(0, 12)}`;
    const keyId = typeof flags['key-id'] === 'string' ? flags['key-id'] : defaultKeyId;

    const signed = buildSignedReleaseManifestFromFile({
      installerPath,
      version,
      downloadUrl,
      privateKeyPem,
      keyId,
      minSchemaVersion:
        typeof flags['min-schema-version'] === 'string' ? Number(flags['min-schema-version']) : 1,
      releaseNotes: {
        ...(typeof flags['notes-lo'] === 'string' ? { lo: flags['notes-lo'] } : {}),
        ...(typeof flags['notes-th'] === 'string' ? { th: flags['notes-th'] } : {}),
        ...(typeof flags['notes-en'] === 'string' ? { en: flags['notes-en'] } : {}),
      },
    });

    if (!verifySignedReleaseManifest(signed, publicKeyPem)) {
      throw new Error('Self-verification of newly signed Ed25519 manifest failed');
    }

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(signed, null, 2)}\n`, 'utf8');
    console.log(`✅ Signed & verified release manifest written to ${outPath}`);
    console.log(`   Version  : ${signed.version}`);
    console.log(`   SHA-256  : ${signed.sha256Hex}`);
    console.log(`   Size     : ${signed.sizeBytes} bytes`);
    console.log(`   Key ID   : ${signed.keyId}`);
    return;
  }

  console.error(
    'Usage:\n  node scripts/sign-release-manifest.ts keygen --out-dir <dir>\n  node scripts/sign-release-manifest.ts sign --installer <exe> --version <x.y.z> --download-url <url> --private-key <pem> [--out <latest.json>]'
  );
  process.exitCode = 1;
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMainModule) {
  runCli();
}
