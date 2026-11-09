import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  requireAuth,
  optionalAuth,
  createHostSessionToken,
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
import type { MusicTrack } from './src/types.ts';

let serverMusicPlaylist: MusicTrack[] = [...DEFAULT_MUSIC_PLAYLIST];

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '5mb' }));

// Direct In-App Host Login (Works on Vercel or any deployed domain without popup windows)
app.post('/api/auth/host-login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanPassword = typeof password === 'string' ? password.trim() : '';
    const expectedPass = process.env.HOST_PASSWORD?.trim() || 'jetbot2026';

    if (cleanEmail !== HOST_EMAIL) {
      return res.status(403).json({
        error: `Chỉ duy nhất email tài khoản Host (${HOST_EMAIL}) mới được phép đăng nhập quyền quản trị.`,
      });
    }

    if (cleanPassword !== expectedPass) {
      return res.status(401).json({
        error: 'Mã xác thực Host không chính xác.',
      });
    }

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
    res.json({ user: dbUser });
  } catch (error: unknown) {
    console.error('Failed to sync authenticated user:', error);
    const message =
      error instanceof Error ? error.message : 'Failed to sync user';
    res.status(500).json({ error: message });
  }
});

// Publicly list all NVIDIA JetBot 3D showcase projects along with their 1-5 star ratings
app.get('/api/projects', async (_req, res) => {
  try {
    const list = await getAllProjects();
    res.json({ projects: list });
  } catch (error: unknown) {
    console.error('Failed to fetch showcase projects:', error);
    const message =
      error instanceof Error ? error.message : 'Failed to fetch projects';
    res.status(500).json({ error: message });
  }
});

// Create a new showcase project
app.post('/api/projects', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const { title, author, webappUrl, thumbnailUrl, description, features } =
      req.body || {};

    if (
      !title ||
      typeof title !== 'string' ||
      !author ||
      typeof author !== 'string' ||
      !webappUrl ||
      typeof webappUrl !== 'string' ||
      !description ||
      typeof description !== 'string'
    ) {
      return res.status(400).json({
        error:
          'Vui lòng điền đầy đủ Tên dự án, Tác giả/Nhóm, URL Webapp và Mô tả.',
      });
    }

    if (!/^https?:\/\/.+/i.test(webappUrl.trim())) {
      return res.status(400).json({
        error: 'URL của Webapp phải bắt đầu bằng http:// hoặc https://',
      });
    }

    const normalizedFeatures = Array.isArray(features)
      ? features.filter((f): f is string => typeof f === 'string')
      : [];

    if (normalizedFeatures.length === 0) {
      return res.status(400).json({
        error: 'Vui lòng chọn ít nhất 1 tính năng nổi bật của Webapp.',
      });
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
      title: title.trim(),
      author: author.trim(),
      webappUrl: webappUrl.trim(),
      thumbnailUrl:
        typeof thumbnailUrl === 'string' && thumbnailUrl.trim()
          ? thumbnailUrl.trim()
          : null,
      description: description.trim(),
      features: normalizedFeatures,
    });

    res.status(201).json({ project: created });
  } catch (error: unknown) {
    console.error('Failed to create showcase project:', error);
    const message =
      error instanceof Error ? error.message : 'Failed to create project';
    res.status(500).json({ error: message });
  }
});

// Submit or update a 1-5 star rating for a project by reviewer name
app.post('/api/projects/:id/rate', async (req, res) => {
  try {
    const projectId = Number(req.params.id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({ error: 'Invalid project ID' });
    }

    const { reviewerName, stars, comment } = req.body || {};
    if (!reviewerName || typeof reviewerName !== 'string' || !reviewerName.trim()) {
      return res.status(400).json({
        error: 'Vui lòng nhập tên người đánh giá.',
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
      reviewerName: reviewerName.trim(),
      stars: Math.round(numStars),
      comment: typeof comment === 'string' ? comment.trim() : null,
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
});

// Delete a specific review of a project (Strictly restricted to authenticated Host account)
app.delete(
  '/api/projects/:id/reviews/:reviewId',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const callerEmail = req.user?.email?.toLowerCase() || '';
      if (callerEmail !== HOST_EMAIL) {
        return res.status(403).json({
          error: 'Chỉ tài khoản Host quản trị viên mới có quyền xóa đánh giá.',
        });
      }

      const projectId = Number(req.params.id);
      const reviewId = Number(req.params.reviewId);
      const reviewerName =
        typeof req.query.reviewerName === 'string'
          ? req.query.reviewerName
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
app.delete('/api/projects/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const callerEmail = req.user?.email?.toLowerCase() || '';
    if (callerEmail !== HOST_EMAIL) {
      return res.status(403).json({
        error: 'Chỉ tài khoản Host quản trị viên mới có quyền xóa dự án.',
      });
    }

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
});

// Increment project evaluation / likes
app.post('/api/projects/:id/like', async (req, res) => {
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
});

// Update a project's thumbnail image (via file upload data URL, Zalo paste, or image URL)
app.patch('/api/projects/:id/thumbnail', async (req, res) => {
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
    const updated = await updateProjectThumbnail(projectId, cleanThumb);
    res.json({ project: updated });
  } catch (error: unknown) {
    console.error('Failed to update project thumbnail:', error);
    const message =
      error instanceof Error ? error.message : 'Failed to update thumbnail';
    res.status(500).json({ error: message });
  }
});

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
