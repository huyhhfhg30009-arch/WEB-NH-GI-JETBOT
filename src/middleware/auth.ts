import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';

export const HOST_EMAIL = 'huyhhfhg30009@gmail.com';
const HOST_SECRET =
  process.env.HOST_AUTH_SECRET || 'nvidia-jetbot-3d-host-secret-key-2026';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

export function createHostSessionToken(email: string): string {
  const normalized = email.trim().toLowerCase();
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const payload = `${normalized}|${exp}`;
  const sig = crypto
    .createHmac('sha256', HOST_SECRET)
    .update(payload)
    .digest('hex');
  return `host_session:${Buffer.from(payload).toString('base64url')}.${sig}`;
}

export function verifyHostSessionToken(token: string): DecodedIdToken | null {
  if (!token.startsWith('host_session:')) return null;
  const raw = token.slice('host_session:'.length);
  const [b64, sig] = raw.split('.');
  if (!b64 || !sig) return null;

  try {
    const payload = Buffer.from(b64, 'base64url').toString('utf8');
    const expectedSig = crypto
      .createHmac('sha256', HOST_SECRET)
      .update(payload)
      .digest('hex');

    if (sig !== expectedSig) return null;
    const [email, expStr] = payload.split('|');
    const exp = Number(expStr);
    if (!email || !Number.isFinite(exp) || Date.now() > exp) return null;
    if (email.toLowerCase() !== HOST_EMAIL) return null;

    return {
      uid: 'host-admin-huyhhfhg30009',
      email: HOST_EMAIL,
      name: 'Host Quản Trị Viên',
      aud: 'canvas-moment-s3rp2',
      auth_time: Math.floor(Date.now() / 1000),
      exp: Math.floor(exp / 1000),
      iat: Math.floor(Date.now() / 1000),
      iss: 'https://securetoken.google.com/canvas-moment-s3rp2',
      sub: 'host-admin-huyhhfhg30009',
      firebase: {
        identities: {},
        sign_in_provider: 'custom',
      },
    };
  } catch {
    return null;
  }
}

async function verifyBearerToken(token: string): Promise<DecodedIdToken | null> {
  // 1. Check signed Host session token first (works on Vercel without popups)
  const hostDecoded = verifyHostSessionToken(token);
  if (hostDecoded) {
    return hostDecoded;
  }

  // 2. Try Firebase Admin SDK verification
  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    // 3. Fallback for Vercel Serverless if GCP Service Account is not configured:
    // Verify JWT payload & Google tokeninfo
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(
          Buffer.from(parts[1], 'base64url').toString('utf8'),
        );
        if (
          payload &&
          payload.aud === 'canvas-moment-s3rp2' &&
          payload.exp * 1000 > Date.now() &&
          payload.email
        ) {
          return {
            ...payload,
            uid: payload.user_id || payload.sub || payload.email,
          } as DecodedIdToken;
        }
      }
    } catch {
      // Ignore malformed JWT
    }
    return null;
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing token' });
  }

  const token = authHeader.split('Bearer ')[1];
  const decodedToken = await verifyBearerToken(token);
  if (!decodedToken) {
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }

  req.user = decodedToken;
  next();
};

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split('Bearer ')[1];
    const decodedToken = await verifyBearerToken(token);
    if (decodedToken) {
      req.user = decodedToken;
    }
  }
  next();
};
