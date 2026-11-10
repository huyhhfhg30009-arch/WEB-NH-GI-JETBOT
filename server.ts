import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  requireAuth,
  requireHostAuth,
  optionalAuth,
  createHostSessionToken,
  safeCompareStrings,
  HOST_EMAIL,
  type AuthRequest,
} from './src/middleware/auth.ts';
import { getOrCreateUser } from './src/db/users.ts';
import {
  getAllProjects,
  createProject,
  deleteProject,
  rateProject,
  deleteProjectReview,
  DuplicateReviewerError,
  incrementProjectLikes,
  updateProjectThumbnail,
} from './src/db/projects.ts';
import { DEFAULT_MUSIC_PLAYLIST } from './src/constants.ts';
import {
  DEFAULT_MODERATION_CONFIG,
  checkProjectSubmissionModeration,
  checkReviewModeration,
  scanTextForSensitiveContent,
} from './src/lib/moderation.ts';
import type {
  ModerationConfig,
  MusicBroadcastState,
  MusicTrack,
  YouTubeSearchResult,
} from './src/types.ts';

let serverMusicPlaylist: MusicTrack[] = [...DEFAULT_MUSIC_PLAYLIST];
let serverBroadcastState: MusicBroadcastState = {
  currentTrackId: DEFAULT_MUSIC_PLAYLIST[0].id,
  currentTrack: { ...DEFAULT_MUSIC_PLAYLIST[0] },
  playlist: [...DEFAULT_MUSIC_PLAYLIST],
  isPlaying: true,
  updatedAt: new Date().toISOString(),
  broadcastBy: HOST_EMAIL,
};
let serverModerationConfig: ModerationConfig = {
  ...DEFAULT_MODERATION_CONFIG,
  customBannedWords: [...DEFAULT_MODERATION_CONFIG.customBannedWords],
  blockedLogs: [],
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Disable Express server fingerprinting header
app.disable('x-powered-by');

// ============================================================================
// 1. MULTI-LAYER HTTP SECURITY HEADERS (ANTI-XSS, ANTI-MIME-SNIFFING, CSP)
// ============================================================================
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=()',
  );
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self' https: data: blob:",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.youtube.com https://s.ytimg.com https://apis.google.com https://*.firebaseio.com https://*.googleapis.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https: http:",
      "media-src 'self' data: blob: https: http:",
      "frame-src 'self' https://www.youtube.com https://youtube.com https://*.firebaseapp.com https://accounts.google.com",
      "connect-src 'self' https: wss: ws:",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; '),
  );
  next();
});

app.use(express.json({ limit: '4mb' }));

// ============================================================================
// 2. IP EXTRACTION, RATE LIMITING & BRUTE-FORCE LOCKOUT FIREWALL
// ============================================================================
function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown-ip';
}

interface RateBucket {
  count: number;
  resetAt: number;
}

interface LoginAttemptRecord {
  failedCount: number;
  firstFailedAt: number;
  lockedUntil: number;
}

const apiRateBuckets = new Map<string, RateBucket>();
const hostLoginAttempts = new Map<string, LoginAttemptRecord>();
let blockedAttackCount = 0;

function createRateLimiter(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const key = `${ip}:${req.baseUrl}${req.path}:${req.method}`;
    const now = Date.now();
    const bucket = apiRateBuckets.get(key);

    if (!bucket || now > bucket.resetAt) {
      apiRateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    bucket.count += 1;
    if (bucket.count > maxRequests) {
      blockedAttackCount += 1;
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: `Hệ thống bảo mật phát hiện thao tác quá nhanh (Rate Limit). Vui lòng đợi ${retryAfterSec} giây trước khi thử lại.`,
      });
    }

    next();
  };
}

// ============================================================================
// 3. PAYLOAD SANITIZATION & DANGEROUS URI / XSS FIREWALL
// ============================================================================
const DANGEROUS_PAYLOAD_REGEX =
  /(<\s*script\b|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml|on(?:error|load|mouseover|click|focus)\s*=)/i;

function sanitizeCleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function containsMaliciousPayload(input: string): boolean {
  return DANGEROUS_PAYLOAD_REGEX.test(input);
}

function isValidHttpUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl.length > 1000 || containsMaliciousPayload(rawUrl)) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname) &&
      parsed.hostname.includes('.')
    );
  } catch {
    return false;
  }
}

function isValidSafeThumbnailUrl(rawThumb: string | null): boolean {
  if (rawThumb === null || rawThumb === '') return true;
  if (rawThumb.length > 600000 || containsMaliciousPayload(rawThumb)) {
    return false;
  }
  // Allow raster data URLs (PNG/JPEG/WEBP/GIF only — strictly block SVG which can contain <script>)
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(rawThumb)) {
    return true;
  }
  if (rawThumb.startsWith('/') && !rawThumb.startsWith('//')) {
    return true;
  }
  return isValidHttpUrl(rawThumb);
}

// ============================================================================
// 4. SECURITY TELEMETRY & STATUS ENDPOINT
// ============================================================================
app.get('/api/security/status', (_req, res) => {
  res.json({
    status: 'protected',
    hostEmail: HOST_EMAIL,
    blockedAttackCount,
    layers: [
      'Zero-Trust Cloud Firestore Rules (ID & Schema Regex Guards)',
      'HMAC-SHA256 Constant-Time Signature & Password Verification',
      'Brute-Force IP Lockout (Tối đa 5 lần sai / 15 phút)',
      'Anti-XSS & Malicious URI / SVG Script Firewall',
      'Per-IP Rate Limiting (Chống Spam & DDoS API)',
      'Content-Security-Policy (CSP) & Nosniff Headers',
    ],
  });
});

// ============================================================================
// 5. DIRECT IN-APP HOST LOGIN WITH BRUTE-FORCE LOCKOUT & TIMING-SAFE CHECK
// ============================================================================
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

app.post('/api/auth/host-login', async (req, res) => {
  try {
    const ip = getClientIp(req);
    const now = Date.now();
    const record = hostLoginAttempts.get(ip);

    if (record && record.lockedUntil > now) {
      blockedAttackCount += 1;
      const remainMin = Math.max(1, Math.ceil((record.lockedUntil - now) / 60000));
      return res.status(429).json({
        error: `Tài khoản quản trị đang tạm khóa bảo vệ từ IP của bạn do nhập sai quá ${MAX_LOGIN_ATTEMPTS} lần. Vui lòng thử lại sau ${remainMin} phút.`,
      });
    }

    const { email, password } = req.body || {};
    const cleanEmail = sanitizeCleanText(email, 200).toLowerCase();
    const cleanPassword = typeof password === 'string' ? password.trim() : '';
    const expectedPass = process.env.HOST_PASSWORD?.trim() || 'jetbot2026';

    const recordFailedAttempt = () => {
      blockedAttackCount += 1;
      const current = hostLoginAttempts.get(ip);
      if (!current || now - current.firstFailedAt > LOGIN_LOCKOUT_MS) {
        hostLoginAttempts.set(ip, {
          failedCount: 1,
          firstFailedAt: now,
          lockedUntil: 0,
        });
      } else {
        current.failedCount += 1;
        if (current.failedCount >= MAX_LOGIN_ATTEMPTS) {
          current.lockedUntil = now + LOGIN_LOCKOUT_MS;
        }
        hostLoginAttempts.set(ip, current);
      }
    };

    if (!safeCompareStrings(cleanEmail, HOST_EMAIL)) {
      recordFailedAttempt();
      return res.status(403).json({
        error: `Chỉ duy nhất email tài khoản Host (${HOST_EMAIL}) mới được phép đăng nhập quyền quản trị.`,
      });
    }

    if (!cleanPassword || !safeCompareStrings(cleanPassword, expectedPass)) {
      recordFailedAttempt();
      const updatedRec = hostLoginAttempts.get(ip);
      const remaining = Math.max(
        0,
        MAX_LOGIN_ATTEMPTS - (updatedRec?.failedCount || 1),
      );
      return res.status(401).json({
        error:
          remaining > 0
            ? `Mã xác thực Host không chính xác. Còn ${remaining} lần thử trước khi khóa bảo vệ 15 phút.`
            : 'Bạn đã nhập sai quá số lần quy định. Tạm khóa đăng nhập 15 phút để chống dò mật khẩu.',
      });
    }

    // Clear failed attempts on valid login
    hostLoginAttempts.delete(ip);

    const token = createHostSessionToken(HOST_EMAIL);
    try {
      await getOrCreateUser(
        'host-admin-huyhhfhg30009',
        HOST_EMAIL,
        'Host Quản Trị Viên',
      );
    } catch {
      // Ignore DB sync warning if DB is offline
    }

    res.json({
      token,
      user: {
        uid: 'host-admin-huyhhfhg30009',
        email: HOST_EMAIL,
        displayName: 'Host Quản Trị Viên (huyhhfhg30009@gmail.com)',
      },
    });
  } catch (error: unknown) {
    console.error('Host login error:', error);
    res.status(500).json({ error: 'Không thể xử lý đăng nhập Host.' });
  }
});

// Get current authenticated user and synchronize with Neon / PostgreSQL
app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const dbUser = await getOrCreateUser(
      req.user.uid,
      req.user.email || `${req.user.uid}@jetbot.local`,
      req.user.name,
    );
    res.json({
      user: dbUser || {
        uid: req.user.uid,
        email: req.user.email,
        displayName: req.user.name,
      },
    });
  } catch (error: unknown) {
    console.error('Failed to sync authenticated user:', error);
    res.json({
      user: {
        uid: req.user?.uid,
        email: req.user?.email,
        displayName: req.user?.name,
      },
    });
  }
});

// Resilient in-memory project store synchronized with PostgreSQL so cross-device project sync works even on serverless/static environments
let serverProjectsFallbackCache: Array<Record<string, unknown>> = [];

// Publicly list all NVIDIA JetBot 3D showcase projects along with their 1-5 star ratings
app.get('/api/projects', async (_req, res) => {
  try {
    const list = await getAllProjects();
    if (Array.isArray(list) && list.length > 0) {
      // Merge any in-memory synced projects that aren't in DB yet
      const merged = [...list] as Array<Record<string, unknown>>;
      for (const cached of serverProjectsFallbackCache) {
        const exists = merged.some(
          (p) =>
            Number(p.id) === Number(cached.id) ||
            (String(p.title || '').trim().toLowerCase() ===
              String(cached.title || '').trim().toLowerCase() &&
              String(p.author || '').trim().toLowerCase() ===
                String(cached.author || '').trim().toLowerCase()),
        );
        if (!exists) {
          merged.unshift(cached);
        }
      }
      serverProjectsFallbackCache = merged;
      return res.json({ projects: merged });
    }
    return res.json({ projects: serverProjectsFallbackCache });
  } catch (error: unknown) {
    console.warn('Database getAllProjects unavailable, serving in-memory cache:', error);
    return res.json({ projects: serverProjectsFallbackCache });
  }
});

// Create a new showcase project (Protected by Rate Limiter & Anti-XSS Validator)
app.post(
  '/api/projects',
  createRateLimiter(25, 60_000),
  optionalAuth,
  async (req: AuthRequest, res) => {
    try {
      const { id, title, author, webappUrl, thumbnailUrl, description, features, likes, reviews, createdAt } =
        req.body || {};

      const cleanTitle = sanitizeCleanText(title, 300);
      const cleanAuthor = sanitizeCleanText(author, 200);
      const cleanWebappUrl = sanitizeCleanText(webappUrl, 1000);
      const cleanDesc = sanitizeCleanText(description, 3000);
      const cleanThumb =
        typeof thumbnailUrl === 'string' && thumbnailUrl.trim()
          ? thumbnailUrl.trim()
          : null;

      if (!cleanTitle || !cleanAuthor || !cleanWebappUrl || !cleanDesc) {
        return res.status(400).json({
          error:
            'Vui lòng điền đầy đủ Tên dự án, Tác giả/Nhóm, URL Webapp và Mô tả.',
        });
      }

      if (
        containsMaliciousPayload(cleanTitle) ||
        containsMaliciousPayload(cleanAuthor) ||
        containsMaliciousPayload(cleanDesc)
      ) {
        blockedAttackCount += 1;
        return res.status(400).json({
          error:
            'Phát hiện mã kịch bản hoặc thẻ không an toàn trong dữ liệu gửi lên.',
        });
      }

      if (!isValidHttpUrl(cleanWebappUrl)) {
        blockedAttackCount += 1;
        return res.status(400).json({
          error:
            'URL của Webapp không hợp lệ (chỉ chấp nhận đường dẫn http:// hoặc https:// an toàn).',
        });
      }

      if (!isValidSafeThumbnailUrl(cleanThumb)) {
        blockedAttackCount += 1;
        return res.status(400).json({
          error:
            'Ảnh đại diện không hợp lệ hoặc chứa định dạng không an toàn (chỉ hỗ trợ PNG, JPG, WEBP, GIF).',
        });
      }

      // Enforce Sensitive Content Moderation Filter
      const modCheck = checkProjectSubmissionModeration(
        {
          title: cleanTitle,
          author: cleanAuthor,
          webappUrl: cleanWebappUrl,
          thumbnailUrl: cleanThumb,
          description: cleanDesc,
        },
        serverModerationConfig,
      );

      if (modCheck.blocked) {
        blockedAttackCount += 1;
        serverModerationConfig.blockedCount += 1;
        serverModerationConfig.blockedLogs.unshift({
          id: Date.now(),
          targetType: 'project',
          summary: `${cleanTitle} (${cleanAuthor})`,
          reason: modCheck.reason,
          matchedTerm: modCheck.matchedTerm,
          category: modCheck.category,
          createdAt: new Date().toISOString(),
        });
        serverModerationConfig.blockedLogs =
          serverModerationConfig.blockedLogs.slice(0, 50);

        return res.status(422).json({
          error: `🚫 CẤM ĐĂNG TẢI NỘI DUNG NHẠY CẢM: ${modCheck.reason} Bài đăng đã bị hệ thống kiểm duyệt tự động chặn.`,
          moderation: modCheck,
        });
      }

      const ALLOWED_FEATURES = new Set([
        'model_3d',
        'control_sim',
        'assembly_guide',
        'component_specs',
      ]);
      const normalizedFeatures = Array.isArray(features)
        ? features
            .filter(
              (f): f is string =>
                typeof f === 'string' && ALLOWED_FEATURES.has(f),
            )
            .slice(0, 10)
        : [];

      if (normalizedFeatures.length === 0) {
        return res.status(400).json({
          error: 'Vui lòng chọn ít nhất 1 tính năng nổi bật của Webapp.',
        });
      }

      try {
        // Check if already exists in DB by title + author to avoid duplicates during cross-device sync
        const existingList = await getAllProjects();
        const existingMatch = existingList.find(
          (p) =>
            p.title.trim().toLowerCase() === cleanTitle.toLowerCase() &&
            p.author.trim().toLowerCase() === cleanAuthor.toLowerCase(),
        );
        if (existingMatch) {
          return res.status(200).json({ project: existingMatch });
        }

        let dbUserId: number | null = null;
        if (req.user) {
          const dbUser = await getOrCreateUser(
            req.user.uid,
            req.user.email || `${req.user.uid}@jetbot.local`,
            req.user.name,
          );
          dbUserId = dbUser?.id ?? null;
        }

        const created = await createProject({
          userId: dbUserId,
          title: cleanTitle,
          author: cleanAuthor,
          webappUrl: cleanWebappUrl,
          thumbnailUrl: cleanThumb,
          description: cleanDesc,
          features: normalizedFeatures,
        });

        serverProjectsFallbackCache = [
          created as unknown as Record<string, unknown>,
          ...serverProjectsFallbackCache.filter(
            (p) =>
              !(
                String(p.title || '').trim().toLowerCase() ===
                  cleanTitle.toLowerCase() &&
                String(p.author || '').trim().toLowerCase() ===
                  cleanAuthor.toLowerCase()
              ),
          ),
        ];

        return res.status(201).json({ project: created });
      } catch (dbErr) {
        console.warn('Database createProject fallback to in-memory cache:', dbErr);
        const fallbackProj = {
          id: Number(id) || Date.now(),
          userId: null,
          title: cleanTitle,
          author: cleanAuthor,
          webappUrl: cleanWebappUrl,
          thumbnailUrl: cleanThumb,
          description: cleanDesc,
          features: normalizedFeatures,
          likes: typeof likes === 'number' && likes >= 0 ? likes : 1,
          reviews: Array.isArray(reviews) ? reviews : [],
          createdAt: typeof createdAt === 'string' ? createdAt : new Date().toISOString(),
        };
        serverProjectsFallbackCache = [
          fallbackProj,
          ...serverProjectsFallbackCache.filter(
            (p) =>
              !(
                String(p.title || '').trim().toLowerCase() ===
                  cleanTitle.toLowerCase() &&
                String(p.author || '').trim().toLowerCase() ===
                  cleanAuthor.toLowerCase()
              ),
          ),
        ];
        return res.status(201).json({ project: fallbackProj });
      }
    } catch (error: unknown) {
      console.error('Failed to create showcase project:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to create project';
      res.status(500).json({ error: message });
    }
  },
);

// Submit a 1-5 star rating for a project by reviewer name (1 name = 1 review enforced + Rate Limited)
app.post(
  '/api/projects/:id/rate',
  createRateLimiter(15, 60_000),
  async (req, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: 'Invalid project ID' });
      }

      const { reviewerName, stars, comment } = req.body || {};
      const cleanName = sanitizeCleanText(reviewerName, 120);
      const cleanComment =
        typeof comment === 'string' ? sanitizeCleanText(comment, 1000) : null;

      if (!cleanName) {
        return res.status(400).json({
          error: 'Vui lòng nhập tên người đánh giá.',
        });
      }

      if (
        containsMaliciousPayload(cleanName) ||
        (cleanComment && containsMaliciousPayload(cleanComment))
      ) {
        blockedAttackCount += 1;
        return res.status(400).json({
          error: 'Nội dung đánh giá chứa ký tự hoặc mã kịch bản không an toàn.',
        });
      }

      // Enforce Sensitive Content Moderation Filter on Review Name & Comment
      const reviewModCheck = checkReviewModeration(
        {
          reviewerName: cleanName,
          comment: cleanComment,
        },
        serverModerationConfig,
      );

      if (reviewModCheck.blocked) {
        blockedAttackCount += 1;
        serverModerationConfig.blockedCount += 1;
        serverModerationConfig.blockedLogs.unshift({
          id: Date.now(),
          targetType: 'review',
          summary: `Đánh giá bởi "${cleanName}"`,
          reason: reviewModCheck.reason,
          matchedTerm: reviewModCheck.matchedTerm,
          category: reviewModCheck.category,
          createdAt: new Date().toISOString(),
        });
        serverModerationConfig.blockedLogs =
          serverModerationConfig.blockedLogs.slice(0, 50);

        return res.status(422).json({
          error: `🚫 CẤM ĐÁNH GIÁ CHỨA NỘI DUNG NHẠY CẢM: ${reviewModCheck.reason}`,
          moderation: reviewModCheck,
        });
      }

      const numStars = Number(stars);
      if (!Number.isFinite(numStars) || numStars < 1 || numStars > 5) {
        return res.status(400).json({
          error: 'Số sao đánh giá phải từ 1 đến 5 sao.',
        });
      }

      const reviews = await rateProject({
        projectId,
        reviewerName: cleanName,
        stars: Math.round(numStars),
        comment: cleanComment,
      });

      res.json({ reviews });
    } catch (error: unknown) {
      if (error instanceof DuplicateReviewerError) {
        return res.status(409).json({ error: error.message });
      }
      console.error('Failed to rate project:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to rate project';
      res.status(500).json({ error: message });
    }
  },
);

// Delete a specific review of a project (Strictly restricted to authenticated Host account)
app.delete(
  '/api/projects/:id/reviews/:reviewId',
  createRateLimiter(30, 60_000),
  requireHostAuth,
  async (req: AuthRequest, res) => {
    try {
      const projectId = Number(req.params.id);
      const reviewId = Number(req.params.reviewId);
      const reviewerName =
        typeof req.query.reviewerName === 'string'
          ? sanitizeCleanText(req.query.reviewerName, 120)
          : undefined;

      if (!Number.isInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: 'Invalid project ID' });
      }

      const reviews = await deleteProjectReview(
        projectId,
        reviewId,
        reviewerName,
      );
      res.json({ reviews });
    } catch (error: unknown) {
      console.error('Failed to delete project review:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to delete review';
      res.status(500).json({ error: message });
    }
  },
);

// Delete a project (Strictly restricted to authenticated Host account)
app.delete(
  '/api/projects/:id',
  createRateLimiter(20, 60_000),
  requireHostAuth,
  async (req: AuthRequest, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: 'Invalid project ID' });
      }
      await deleteProject(projectId);
      res.json({ deletedId: projectId });
    } catch (error: unknown) {
      console.error('Failed to delete project:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to delete project';
      res.status(500).json({ error: message });
    }
  },
);

// Increment project evaluation / likes (Rate limited per IP)
app.post(
  '/api/projects/:id/like',
  createRateLimiter(25, 60_000),
  async (req, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: 'Invalid project ID' });
      }
      const updated = await incrementProjectLikes(projectId);
      if (!updated) {
        return res.status(404).json({ error: 'Project not found' });
      }
      res.json({ project: updated });
    } catch (error: unknown) {
      console.error('Failed to like project:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to like project';
      res.status(500).json({ error: message });
    }
  },
);

// Update a project's thumbnail image (Validated against SVG/XSS & Rate Limited)
app.patch(
  '/api/projects/:id/thumbnail',
  createRateLimiter(15, 60_000),
  async (req, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: 'Invalid project ID' });
      }
      const { thumbnailUrl } = req.body || {};
      const cleanThumb =
        typeof thumbnailUrl === 'string' && thumbnailUrl.trim()
          ? thumbnailUrl.trim()
          : null;

      if (!isValidSafeThumbnailUrl(cleanThumb)) {
        blockedAttackCount += 1;
        return res.status(400).json({
          error:
            'Ảnh đại diện không hợp lệ hoặc chứa mã không an toàn (chỉ hỗ trợ PNG, JPG, WEBP, GIF).',
        });
      }

      const updated = await updateProjectThumbnail(projectId, cleanThumb);
      res.json({ project: updated });
    } catch (error: unknown) {
      console.error('Failed to update project thumbnail:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to update thumbnail';
      res.status(500).json({ error: message });
    }
  },
);

// ============================================================================
// 6. BACKGROUND MUSIC API ROUTES (HOST-RESTRICTED MUTATIONS & BROADCAST SYNC)
// ============================================================================
app.get('/api/music', (_req, res) => {
  res.json({ tracks: serverMusicPlaylist });
});

app.get(
  '/api/music/search-youtube',
  createRateLimiter(120, 60_000),
  async (req, res) => {
    const rawQuery = String(req.query.q || '').trim();
    if (!rawQuery) {
      return res.json({ results: [] });
    }

    const cleanQuery = sanitizeCleanText(rawQuery, 200);
    if (!cleanQuery) {
      return res.json({ results: [] });
    }

    // 1. Direct YouTube URL check (ONLY match actual youtube.com / youtu.be URLs, never plain 11-char search words)
    const directYtMatch = cleanQuery.match(
      /(?:youtube\.com\/watch\?.*v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/|youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/i,
    );
    if (directYtMatch?.[1]) {
      const directId = directYtMatch[1];
      let directTitle = `YouTube Video (${directId})`;
      let directAuthor = 'YouTube';
      let directThumb = `https://img.youtube.com/vi/${directId}/hqdefault.jpg`;

      try {
        const oembedRes = await fetch(
          `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${directId}&format=json`,
          { headers: { 'User-Agent': 'Mozilla/5.0' } },
        );
        if (oembedRes.ok) {
          const odata = (await oembedRes.json()) as {
            title?: string;
            author_name?: string;
            thumbnail_url?: string;
          };
          if (odata.title) directTitle = odata.title;
          if (odata.author_name) directAuthor = odata.author_name;
          if (odata.thumbnail_url) directThumb = odata.thumbnail_url;
        }
      } catch {
        // Use default fallback metadata
      }

      const modDirect = scanTextForSensitiveContent(directTitle, 'Tiêu đề', serverModerationConfig);
      if (modDirect.blocked) {
        return res.status(422).json({
          error: modDirect.reason,
          message: modDirect.reason,
          results: [],
        });
      }

      return res.json({
        results: [
          {
            videoId: directId,
            title: directTitle.slice(0, 200),
            channel: directAuthor.slice(0, 100),
            thumbnail: directThumb,
            duration: '',
            url: `https://www.youtube.com/watch?v=${directId}`,
          },
        ],
      });
    }

    // 2. Sensitive query check
    const modCheck = scanTextForSensitiveContent(cleanQuery, 'Từ khóa tìm kiếm', serverModerationConfig);
    if (modCheck.blocked) {
      return res.status(422).json({
        error: modCheck.reason,
        message: modCheck.reason,
        results: [],
      });
    }

    const results: YouTubeSearchResult[] = [];

    const parseInnerTubeItems = (data: unknown) => {
      const typed = data as {
        contents?: {
          twoColumnSearchResultsRenderer?: {
            primaryContents?: {
              sectionListRenderer?: {
                contents?: Array<{
                  itemSectionRenderer?: {
                    contents?: Array<{
                      videoRenderer?: {
                        videoId?: string;
                        title?: { runs?: Array<{ text?: string }>; simpleText?: string };
                        ownerText?: { runs?: Array<{ text?: string }> };
                        shortBylineText?: { runs?: Array<{ text?: string }> };
                        thumbnail?: { thumbnails?: Array<{ url?: string }> };
                        lengthText?: { simpleText?: string };
                      };
                    }>;
                  };
                }>;
              };
            };
          };
        };
      };

      const sections =
        typed?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];

      for (const sec of sections) {
        const items = sec?.itemSectionRenderer?.contents || [];
        for (const item of items) {
          if (item.videoRenderer) {
            const vr = item.videoRenderer;
            const videoId = String(vr.videoId || '');
            if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) continue;

            const title =
              vr.title?.runs?.map((r) => r.text || '').join('') ||
              vr.title?.simpleText ||
              '';
            const channel =
              vr.ownerText?.runs?.map((r) => r.text || '').join('') ||
              vr.shortBylineText?.runs?.map((r) => r.text || '').join('') ||
              'YouTube';
            const thumbnail =
              vr.thumbnail?.thumbnails?.[vr.thumbnail.thumbnails.length - 1]?.url ||
              `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
            const duration = vr.lengthText?.simpleText || '';

            const checkTitle = scanTextForSensitiveContent(title, 'Tiêu đề', serverModerationConfig);
            if (!checkTitle.blocked && !results.some((r) => r.videoId === videoId)) {
              results.push({
                videoId,
                title: title.slice(0, 200),
                channel: channel.slice(0, 100),
                thumbnail,
                duration,
                url: `https://www.youtube.com/watch?v=${videoId}`,
              });
            }

            if (results.length >= 14) break;
          }
        }
        if (results.length >= 14) break;
      }
    };

    // 3. Strategy 1: YouTube InnerTube API (Direct, fast, and resilient)
    try {
      const fetchInnerTube = async (qStr: string) => {
        const innertubeRes = await fetch(
          'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
              'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
            },
            body: JSON.stringify({
              context: {
                client: {
                  clientName: 'WEB',
                  clientVersion: '2.20240101.00.00',
                  hl: 'vi',
                  gl: 'VN',
                },
              },
              query: qStr,
            }),
          },
        );
        if (innertubeRes.ok) {
          return await innertubeRes.json();
        }
        return null;
      };

      const needsAudioBoost = !/(lyrics|lyric|audio|vietsub|lofi|remix|cover|karaoke)/i.test(cleanQuery);
      const [primaryData, audioData] = await Promise.all([
        fetchInnerTube(cleanQuery),
        needsAudioBoost ? fetchInnerTube(`${cleanQuery} lyrics audio`).catch(() => null) : Promise.resolve(null),
      ]);

      if (primaryData) parseInnerTubeItems(primaryData);
      if (audioData) parseInnerTubeItems(audioData);
    } catch (itErr) {
      console.warn('YouTube InnerTube search failed, attempting fallback:', itErr);
    }

    // 4. Strategy 2: HTML Scrape Fallback if InnerTube returned no items
    if (results.length === 0) {
      try {
        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQuery)}`;
        const response = await fetch(searchUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Language': 'vi,en;q=0.9',
          },
        });

        if (response.ok) {
          const html = await response.text();
          const match =
            html.match(/var ytInitialData = ({.*?});<\/script>/s) ||
            html.match(/window\["ytInitialData"\] = ({.*?});<\/script>/s);

          if (match) {
            try {
              const data = JSON.parse(match[1]);
              parseInnerTubeItems(data);
            } catch {
              // Ignore JSON parse failure
            }
          }

          // Regex fallback
          if (results.length === 0) {
            const regex =
              /"videoRenderer":{"videoId":"([a-zA-Z0-9_-]{11})","thumbnail":{"thumbnails":\[{"url":"([^"]+)"/g;
            let m: RegExpExecArray | null;
            while ((m = regex.exec(html)) !== null && results.length < 8) {
              const videoId = m[1];
              if (!results.some((r) => r.videoId === videoId)) {
                results.push({
                  videoId,
                  title: `YouTube Video (${videoId})`,
                  channel: 'YouTube Music',
                  thumbnail: m[2],
                  duration: '',
                  url: `https://www.youtube.com/watch?v=${videoId}`,
                });
              }
            }
          }
        }
      } catch (htmlErr) {
        console.warn('YouTube HTML scrape fallback also failed:', htmlErr);
      }
    }

    // 5. Strategy 3: Piped Public API Fallback if YouTube direct endpoints were blocked
    if (results.length === 0) {
      try {
        const pipedRes = await fetch(
          `https://api.piped.private.coffee/search?q=${encodeURIComponent(cleanQuery)}&filter=videos`,
          { headers: { Accept: 'application/json' } },
        );
        if (pipedRes.ok) {
          const pipedData = (await pipedRes.json()) as {
            items?: Array<{
              url?: string;
              title?: string;
              uploaderName?: string;
              thumbnail?: string;
              duration?: number;
            }>;
          };
          for (const item of pipedData.items || []) {
            const vidMatch = String(item.url || '').match(/v=([a-zA-Z0-9_-]{11})/);
            if (!vidMatch?.[1]) continue;
            const videoId = vidMatch[1];
            const title = String(item.title || `YouTube (${videoId})`);
            const checkTitle = scanTextForSensitiveContent(title, 'Tiêu đề', serverModerationConfig);
            if (checkTitle.blocked || results.some((r) => r.videoId === videoId)) continue;
            const durSec = Number(item.duration) || 0;
            const duration =
              durSec > 0
                ? `${Math.floor(durSec / 60)}:${String(durSec % 60).padStart(2, '0')}`
                : '';
            results.push({
              videoId,
              title: title.slice(0, 200),
              channel: String(item.uploaderName || 'YouTube').slice(0, 100),
              thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
              duration,
              url: `https://www.youtube.com/watch?v=${videoId}`,
            });
            if (results.length >= 10) break;
          }
        }
      } catch (pipedErr) {
        console.warn('Piped fallback failed:', pipedErr);
      }
    }

    // Prioritize embed-friendly music results (Lyrics, Audio, Topic, Vietsub, Lofi, Remix) ahead of VEVO/Official Music Videos that block 3rd-party iframe embedding (Error 150)
    const embedScore = (item: YouTubeSearchResult): number => {
      const t = item.title.toLowerCase();
      const c = item.channel.toLowerCase();
      let score = 0;
      if (/(lyrics|lyric|lời bài hát|vietsub|audio|official audio|topic|lofi|chill|remix|cover|acoustic)/i.test(t)) {
        score += 3;
      }
      if (c.includes('- topic')) {
        score += 2;
      }
      if (/(official music video|official video|m\/v|\bmv\b)/i.test(t) || c.endsWith('vevo')) {
        score -= 2;
      }
      return score;
    };

    const sortedResults = [...results]
      .sort((a, b) => embedScore(b) - embedScore(a))
      .slice(0, 10);

    return res.json({ results: sortedResults });
  },
);

app.get('/api/music/broadcast', (_req, res) => {
  res.json({
    broadcast: serverBroadcastState,
    tracks: serverMusicPlaylist,
  });
});

app.post(
  '/api/music/broadcast',
  createRateLimiter(30, 60_000),
  requireHostAuth,
  (req: AuthRequest, res) => {
    const { currentTrackId, isPlaying } = req.body || {};
    const track = serverMusicPlaylist.find((t) => t.id === Number(currentTrackId)) || serverMusicPlaylist[0];
    if (track) {
      serverBroadcastState = {
        currentTrackId: track.id,
        currentTrack: { ...track },
        playlist: [...serverMusicPlaylist],
        isPlaying: typeof isPlaying === 'boolean' ? isPlaying : true,
        updatedAt: new Date().toISOString(),
        broadcastBy: HOST_EMAIL,
      };
    }
    res.json({ broadcast: serverBroadcastState });
  },
);

function getServerTrackDedupKeys(track: MusicTrack): string[] {
  const keys: string[] = [`id:${track.id}`];
  const ytMatch = track.url.match(
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
  );
  const ytId = (track.youtubeId || (ytMatch ? ytMatch[1] : '') || '').trim().toLowerCase();
  if (ytId) {
    keys.push(`yt:${ytId}`);
  }
  const normUrl = (track.url || '').trim().toLowerCase().replace(/\/+$/, '');
  if (normUrl) {
    keys.push(`url:${normUrl}`);
  }
  const normTitle = (track.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (normTitle) {
    keys.push(`title:${normTitle}`);
  }
  return keys;
}

app.post(
  '/api/music',
  createRateLimiter(20, 60_000),
  requireHostAuth,
  (req: AuthRequest, res) => {
    const { id, title, artist, sourceType, url, youtubeId } = req.body || {};
    const cleanTitle = sanitizeCleanText(title, 250);
    const cleanArtist = sanitizeCleanText(artist || 'Nhạc nền Hub', 200);
    const cleanUrl = sanitizeCleanText(url, 2000);

    if (!cleanTitle || !cleanUrl || !isValidHttpUrl(cleanUrl)) {
      blockedAttackCount += 1;
      return res.status(400).json({
        error: 'Tên bài hát hoặc đường dẫn nhạc không hợp lệ.',
      });
    }

    const newTrack: MusicTrack = {
      id: Number(id) || Date.now(),
      title: cleanTitle,
      artist: cleanArtist,
      sourceType: sourceType === 'youtube' ? 'youtube' : 'audio',
      url: cleanUrl,
      youtubeId:
        typeof youtubeId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(youtubeId)
          ? youtubeId
          : null,
      addedBy: HOST_EMAIL,
      createdAt: new Date().toISOString(),
    };

    const incomingKeys = new Set(getServerTrackDedupKeys(newTrack));
    const existingDuplicate = serverMusicPlaylist.find((t) =>
      getServerTrackDedupKeys(t).some((k) => incomingKeys.has(k)),
    );
    if (!existingDuplicate) {
      serverMusicPlaylist.push(newTrack);
    }

    serverBroadcastState = {
      ...serverBroadcastState,
      playlist: [...serverMusicPlaylist],
      updatedAt: new Date().toISOString(),
      broadcastBy: HOST_EMAIL,
    };

    res.status(201).json({
      track: existingDuplicate || newTrack,
      duplicate: Boolean(existingDuplicate),
      tracks: serverMusicPlaylist,
      broadcast: serverBroadcastState,
    });
  },
);

app.post(
  '/api/music/deduplicate',
  createRateLimiter(20, 60_000),
  requireHostAuth,
  (_req: AuthRequest, res) => {
    const seenKeys = new Set<string>();
    const uniqueTracks: MusicTrack[] = [];
    const removedIds: number[] = [];

    for (const track of serverMusicPlaylist) {
      const keys = getServerTrackDedupKeys(track);
      const isDup = keys.some((k) => seenKeys.has(k));
      if (isDup) {
        removedIds.push(track.id);
      } else {
        keys.forEach((k) => seenKeys.add(k));
        uniqueTracks.push(track);
      }
    }

    serverMusicPlaylist =
      uniqueTracks.length > 0 ? uniqueTracks : [...DEFAULT_MUSIC_PLAYLIST];
    const activeStillExists = serverMusicPlaylist.some(
      (t) => t.id === serverBroadcastState.currentTrackId,
    );
    const fallback = serverMusicPlaylist[0] || DEFAULT_MUSIC_PLAYLIST[0];
    serverBroadcastState = {
      currentTrackId: activeStillExists
        ? serverBroadcastState.currentTrackId
        : fallback.id,
      currentTrack: activeStillExists
        ? serverBroadcastState.currentTrack
        : { ...fallback },
      playlist: [...serverMusicPlaylist],
      isPlaying: serverBroadcastState.isPlaying,
      updatedAt: new Date().toISOString(),
      broadcastBy: HOST_EMAIL,
    };

    res.json({
      removedCount: removedIds.length,
      removedIds,
      tracks: serverMusicPlaylist,
      broadcast: serverBroadcastState,
    });
  },
);

app.delete(
  '/api/music/:id',
  createRateLimiter(20, 60_000),
  requireHostAuth,
  (req: AuthRequest, res) => {
    const trackId = Number(req.params.id);
    serverMusicPlaylist = serverMusicPlaylist.filter((t) => t.id !== trackId);
    if (serverBroadcastState.currentTrackId === trackId) {
      const fallback = serverMusicPlaylist[0] || DEFAULT_MUSIC_PLAYLIST[0];
      serverBroadcastState = {
        currentTrackId: fallback.id,
        currentTrack: { ...fallback },
        playlist: [...serverMusicPlaylist],
        isPlaying: serverBroadcastState.isPlaying,
        updatedAt: new Date().toISOString(),
        broadcastBy: HOST_EMAIL,
      };
    } else {
      serverBroadcastState.playlist = [...serverMusicPlaylist];
      serverBroadcastState.updatedAt = new Date().toISOString();
    }
    res.json({
      deletedId: trackId,
      tracks: serverMusicPlaylist,
      broadcast: serverBroadcastState,
    });
  },
);

// ============================================================================
// 7. HOST SENSITIVE CONTENT MODERATION FILTER API
// ============================================================================
app.get('/api/moderation', (_req, res) => {
  res.json({ config: serverModerationConfig });
});

app.put(
  '/api/moderation',
  createRateLimiter(30, 60_000),
  requireHostAuth,
  (req: AuthRequest, res) => {
    const body = (req.body || {}) as Partial<ModerationConfig>;
    serverModerationConfig = {
      enabled:
        typeof body.enabled === 'boolean'
          ? body.enabled
          : serverModerationConfig.enabled,
      blockAdultNsfw:
        typeof body.blockAdultNsfw === 'boolean'
          ? body.blockAdultNsfw
          : serverModerationConfig.blockAdultNsfw,
      blockGamblingScam:
        typeof body.blockGamblingScam === 'boolean'
          ? body.blockGamblingScam
          : serverModerationConfig.blockGamblingScam,
      blockProfanityViolence:
        typeof body.blockProfanityViolence === 'boolean'
          ? body.blockProfanityViolence
          : serverModerationConfig.blockProfanityViolence,
      blockSuspiciousUrls:
        typeof body.blockSuspiciousUrls === 'boolean'
          ? body.blockSuspiciousUrls
          : serverModerationConfig.blockSuspiciousUrls,
      hideFlaggedFromPublic:
        typeof body.hideFlaggedFromPublic === 'boolean'
          ? body.hideFlaggedFromPublic
          : serverModerationConfig.hideFlaggedFromPublic,
      customBannedWords: Array.isArray(body.customBannedWords)
        ? body.customBannedWords
            .map((w) => sanitizeCleanText(w, 100))
            .filter(Boolean)
            .slice(0, 200)
        : serverModerationConfig.customBannedWords,
      blockedCount:
        typeof body.blockedCount === 'number' && body.blockedCount >= 0
          ? body.blockedCount
          : serverModerationConfig.blockedCount,
      blockedLogs: Array.isArray(body.blockedLogs)
        ? body.blockedLogs.slice(0, 50)
        : serverModerationConfig.blockedLogs,
      updatedAt: new Date().toISOString(),
    };
    res.json({ config: serverModerationConfig });
  },
);

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NVIDIA JetBot 3D Showcase Hub running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
