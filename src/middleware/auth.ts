import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getDatabaseMissingMessage } from '../db/index.ts';
import { upsertProfileFromAuth } from '../db/queries.ts';
import { adminAuth, firebaseProjectId } from '../lib/firebase-admin.ts';
import type { UserRole } from '../types/index.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  profile?: {
    id: string;
    firebaseUid: string;
    email: string;
    fullName: string | null;
    avatarUrl: string | null;
    role: UserRole;
  };
}

function describeAuthError(error: unknown): { status: number; message: string; code?: string } {
  const err = error as { code?: string; message?: string };
  const code = err?.code;
  if (code === 'auth/id-token-expired') {
    return {
      status: 401,
      code,
      message: 'Your sign-in session expired. Please sign out and sign back in.',
    };
  }
  if (code === 'auth/id-token-revoked') {
    return {
      status: 401,
      code,
      message: 'Your sign-in session was revoked. Please sign in again.',
    };
  }
  if (code === 'auth/argument-error' || code === 'auth/invalid-id-token') {
    return {
      status: 401,
      code,
      message: `Invalid Firebase ID token for project "${firebaseProjectId}". Check that your frontend and backend use the same Firebase project.`,
    };
  }
  return {
    status: 401,
    code,
    message: err?.message
      ? `Authentication verification failed: ${err.message}`
      : 'Invalid or expired authentication session.',
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authentication required. Please sign in before uploading or importing videos.',
      code: 'AUTH_MISSING_HEADER',
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({
      error: 'Authentication token is missing. Please sign in again.',
      code: 'AUTH_EMPTY_TOKEN',
    });
    return;
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
  } catch (error) {
    console.error('Firebase ID token verification failed:', error);
    const described = describeAuthError(error);
    res.status(described.status).json({ error: described.message, code: described.code });
    return;
  }

  const dbMissing = getDatabaseMissingMessage();
  if (dbMissing) {
    res.status(503).json({ error: dbMissing, code: 'DATABASE_NOT_CONFIGURED' });
    return;
  }

  try {
    const profile = await upsertProfileFromAuth({
      firebaseUid: decoded.uid,
      email: decoded.email ?? '',
      fullName: (decoded.name as string | undefined) ?? null,
      avatarUrl: (decoded.picture as string | undefined) ?? null,
    });

    req.profile = {
      id: profile.id,
      firebaseUid: profile.firebaseUid,
      email: profile.email,
      fullName: profile.fullName,
      avatarUrl: profile.avatarUrl,
      role: profile.role,
    };
    next();
  } catch (error) {
    console.error('Database profile sync failed during auth:', error);
    const causeMsg =
      error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
    res.status(503).json({
      error: causeMsg
        ? `Database error while loading your account: ${causeMsg}`
        : error instanceof Error
          ? error.message
          : 'Database error while loading your account.',
      code: 'DATABASE_ERROR',
    });
  }
};

export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void => {
  if (!req.profile || req.profile.role !== 'admin') {
    res.status(403).json({ error: 'Administrator access required.' });
    return;
  }
  next();
};
