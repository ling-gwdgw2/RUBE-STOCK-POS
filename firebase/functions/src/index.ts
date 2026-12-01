/**
 * RUBE-STOCK-POS v3.1 Cloud Companion Firebase Cloud Functions v2 Entrypoint (`src/index.ts`)
 *
 * Exports 5 regional (`asia-southeast1`) HTTPS v2 functions:
 * - `createPairingSession`
 * - `claimPairingSession`
 * - `pollPairingSession`
 * - `ingestPosOutboxBatch`
 * - `revokeTerminal`
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import type { Request, Response } from 'express';
import {
  CloudCompanionService,
  extractBearerToken,
} from './cloud-companion-handlers';
import {
  CloudHttpError,
  type ClaimPairingRequestDto,
  type CreatePairingRequestDto,
  type IngestOutboxBatchRequestDto,
  type PollPairingRequestDto,
  type RevokeTerminalRequestDto,
} from './types';

if (getApps().length === 0) {
  initializeApp();
}

setGlobalOptions({
  region: 'asia-southeast1',
  maxInstances: 20,
});

function createService(): CloudCompanionService {
  return new CloudCompanionService({
    db: getFirestore(),
    auth: getAuth(),
    messaging: getMessaging(),
  });
}

function applyCors(req: Request, res: Response): boolean {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim().length > 0) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Rube-POS-Version');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return true;
  }
  return false;
}

function resolveClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0]?.trim() || 'unknown';
  }
  return req.ip || 'unknown';
}

function wrapPostHandler(
  handler: (req: Request, service: CloudCompanionService) => Promise<Record<string, unknown>>
) {
  return onRequest(async (req, res) => {
    if (applyCors(req, res)) return;
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' });
      return;
    }
    try {
      const payload = await handler(req, createService());
      res.status(200).json(payload);
    } catch (err) {
      if (err instanceof CloudHttpError) {
        res.status(err.statusCode).json({
          error: err.code,
          message: err.message,
          ...(err.extra ?? {}),
        });
        return;
      }
      const message = err instanceof Error ? err.message : 'Internal server error';
      res.status(500).json({ error: 'INTERNAL_ERROR', message });
    }
  });
}

export const createPairingSession = wrapPostHandler(async (req, service) => {
  const body = (req.body ?? {}) as CreatePairingRequestDto;
  return service.createPairingSession(body, resolveClientIp(req));
});

export const claimPairingSession = wrapPostHandler(async (req, service) => {
  const token = extractBearerToken(req.headers.authorization);
  const body = (req.body ?? {}) as ClaimPairingRequestDto;
  return service.claimPairingSession(token, body);
});

export const pollPairingSession = wrapPostHandler(async (req, service) => {
  const body = (req.body ?? {}) as PollPairingRequestDto;
  return service.pollPairingSession(body);
});

export const ingestPosOutboxBatch = wrapPostHandler(async (req, service) => {
  const token = extractBearerToken(req.headers.authorization);
  const body = (req.body ?? {}) as IngestOutboxBatchRequestDto;
  return service.ingestPosOutboxBatch(token, body);
});

export const revokeTerminal = wrapPostHandler(async (req, service) => {
  const token = extractBearerToken(req.headers.authorization);
  const body = (req.body ?? {}) as RevokeTerminalRequestDto;
  return service.revokeTerminal(token, body);
});
