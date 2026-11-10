import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';

export const HOST_EMAIL = 'huyhhfhg30009@gmail.com';
const FIREBASE_PROJECT_ID = 'canvas-moment-s3rp2';
const HOST_SECRET =
  process.env.HOST_AUTH_SECRET || 'nvidia-jetbot-3d-host-secret-key-2026-hardened';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

/**
 * Constant-time string comparison using HMAC-SHA256 digests to prevent
 * timing side-channel attacks when verifying passwords or signatures.
 */
export function safeCompareStrings(a: string, b: string): boolean {
  const hashA = crypto.createHmac('sha256', HOST_SECRET).update(a).digest();
  const hashB = crypto.createHmac('sha256', HOST_SECRET).update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB) && a.length === b.length;
}

export function createHostSessionToken(email: string): string {
  const normalized = email.trim().toLowerCase();
  const issuedAt = Date.now();
  const exp = issuedAt + 24 * 60 * 60 * 1000; // 24 hours strict session lifetime
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${normalized}|${issuedAt}|${exp}|${nonce}`;
  const sig = crypto
    .createHmac('sha256', HOST_SECRET)
    .update(payload)
    .digest('hex');
  return `host_session:${Buffer.from(payload).toString('base64url')}.${sig}`;
}

export function verifyHostSessionToken(token: string): DecodedIdToken | null {
  if (!token || typeof token !== 'string' || !token.startsWith('host_session:')) {
    return null;
  }
  const raw = token.slice('host_session:'.length);
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  if (!b64 || !sig || sig.length !== 64) return null;

  try {
    const payload = Buffer.from(b64, 'base64url').toString('utf8');
    const expectedSig = crypto
      .createHmac('sha256', HOST_SECRET)
      .update(payload)
      .digest('hex');

    if (!safeCompareStrings(sig, expectedSig)) {
      return null;
    }

    const segments = payload.split('|');
    if (segments.length < 2) return null;
    const email = segments[0];
    const exp = Number(segments.length >= 3 ? segments[2] : segments[1]);

    if (!email || !Number.isFinite(exp) || Date.now() > exp) {
      return null;
    }
    if (email.toLowerCase() !== HOST_EMAIL) {
      return null;
    }

    return {
      uid: 'host-admin-huyhhfhg30009',
      email: HOST_EMAIL,
      email_verified: true,
      name: 'Host Quản Trị Viên',
      aud: FIREBASE_PROJECT_ID,
      auth_time: Math.floor(Date.now() / 1000),
      exp: Math.floor(exp / 1000),
      iat: Math.floor(Date.now() / 1000),
      iss: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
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

async function verifyGoogleTokenInfoRemote(
  idToken: string,
): Promise<DecodedIdToken | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      { signal: controller.signal },
    );
    clearTimeout(timer);
    if (!response.ok) return null;

    const data = (await response.json()) as {
      aud?: string;
      sub?: string;
      email?: string;
      email_verified?: string | boolean;
      name?: string;
      exp?: string | number;
      iat?: string | number;
    };

    const expSec = Number(data.exp);
    const isVerified =
      data.email_verified === true || data.email_verified === 'true';

    if (
      !data ||
      data.aud !== FIREBASE_PROJECT_ID ||
      !data.sub ||
      !data.email ||
      !isVerified ||
      !Number.isFinite(expSec) ||
      expSec * 1000 <= Date.now()
    ) {
      return null;
    }

    return {
      uid: data.sub,
      sub: data.sub,
      email: data.email.toLowerCase(),
      email_verified: true,
      name: data.name || data.email,
      aud: FIREBASE_PROJECT_ID,
      auth_time: Number(data.iat) || Math.floor(Date.now() / 1000),
      iat: Number(data.iat) || Math.floor(Date.now() / 1000),
      exp: expSec,
      iss: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      firebase: {
        identities: {},
        sign_in_provider: 'google.com',
      },
    };
  } catch {
    return null;
  }
}

async function verifyBearerToken(token: string): Promise<DecodedIdToken | null> {
  if (!token || typeof token !== 'string' || token.length > 4096) {
    return null;
  }

  // 1. Check HMAC-SHA256 signed Host session token first
  const hostDecoded = verifyHostSessionToken(token);
  if (hostDecoded) {
    return hostDecoded;
  }

  // 2. Try Firebase Admin SDK cryptographic verification
  try {
    return await adminAuth.verifyIdToken(token, true);
  } catch {
    // 3. Cryptographic fallback via Google's official OAuth2 tokeninfo endpoint
    // (Never trust unverified base64 JWT payloads)
    return await verifyGoogleTokenInfoRemote(token);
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

  const token = authHeader.slice('Bearer '.length).trim();
  const decodedToken = await verifyBearerToken(token);
  if (!decodedToken) {
    return res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
  }

  req.user = decodedToken;
  next();
};

export const requireHostAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Từ chối truy cập: Yêu cầu xác thực tài khoản Quản trị viên (Host).',
    });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const decodedToken = await verifyBearerToken(token);
  if (!decodedToken) {
    return res.status(401).json({
      error: 'Phiên đăng nhập Host không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
    });
  }

  const callerEmail = decodedToken.email?.toLowerCase() || '';
  if (callerEmail !== HOST_EMAIL) {
    return res.status(403).json({
      error: `Chỉ duy nhất tài khoản Host (${HOST_EMAIL}) mới có quyền thực hiện thao tác quản trị này.`,
    });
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
    const token = authHeader.slice('Bearer '.length).trim();
    const decodedToken = await verifyBearerToken(token);
    if (decodedToken) {
      req.user = decodedToken;
    }
  }
  next();
};
