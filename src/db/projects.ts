import { and, desc, eq, sql } from 'drizzle-orm';
import { db, ensureDatabaseTables } from './index.ts';
import { projectRatings, projects } from './schema.ts';

export interface CreateProjectInput {
  userId?: number | null;
  title: string;
  author: string;
  webappUrl: string;
  thumbnailUrl?: string | null;
  description: string;
  features: string[];
}

export interface RateProjectInput {
  projectId: number;
  reviewerName: string;
  stars: number;
  comment?: string | null;
}

export const INITIAL_JETBOT_PROJECTS: CreateProjectInput[] = [
  {
    title: 'JetBot ROS SLAM & RPLIDAR A1 Autonomous Navigator',
    author: 'Nhóm AI Robotics Bách Khoa (Team Alpha)',
    webappUrl: 'https://jetbot.org/master/examples/road_following.html',
    thumbnailUrl: '/assets/aistudio/61Y98glw9hL_f41da22d.jpg',
    description:
      'Mô hình 3D Waveshare JetBot ROS tích hợp cảm biến quét laser 360° RPLIDAR A1, camera góc rộng IMX219 trên giá đỡ chữ A xanh lá và cặp bánh mâm xanh dương 10 chấu. Hỗ trợ mô phỏng tia quét SLAM và điều khiển vi sai trực tiếp.',
    features: ['model_3d', 'control_sim', 'assembly_guide', 'component_specs'],
  },
  {
    title: 'JetBot CAD Exploded Assembly & BOM Studio',
    author: 'CLB Kỹ thuật Robot & Tự động hóa (STEM Lab)',
    webappUrl: 'https://jetbot.org/master/bill_of_materials.html',
    thumbnailUrl:
      '/assets/aistudio/1793236899666_8889642223918690408_g3460653462225003312_d81b4cf262b03bcfbb460f7f3c478c22_5d89ca18.jpg',
    description:
      'Trình xem phân rã (Exploded View) toàn bộ kết cấu cơ khí nhiều tầng của JetBot: Mâm nhôm tròn xanh lá, 2 bánh đa hướng xoay 360° dưới gầm, bo mở rộng Waveshare, Jetson Nano kèm quạt 40mm và tháp RPLIDAR A1.',
    features: ['model_3d', 'assembly_guide', 'component_specs'],
  },
  {
    title: 'JetBot Teleop & Differential Kinematics Lab',
    author: 'Nguyễn Minh Quân & Trần Hoàng Nam (Lớp 12A1)',
    webappUrl: 'https://jetbot.org/master/examples/teleoperation.html',
    thumbnailUrl:
      '/assets/aistudio/1793236899845_8889642223918690408_g3460653462225003312_88e6207bc4ef2cb56e8c7a46b816381e_67e497ae.jpg',
    description:
      'Phòng thí nghiệm giả lập động học vi sai hai bánh (Differential Drive Kinematics) cho NVIDIA JetBot. Hỗ trợ điều khiển trực tiếp bằng bàn phím WASD, đo vận tốc góc từng bánh xe và kiểm tra quỹ đạo tránh vật cản.',
    features: ['model_3d', 'control_sim', 'component_specs'],
  },
];

const INITIAL_SEED_RATINGS: Array<{
  projectIndex: number;
  reviewerName: string;
  stars: number;
  comment: string;
}> = [
  {
    projectIndex: 0,
    reviewerName: 'TS. Lê Hoàng Việt (Giảng viên Cơ điện tử)',
    stars: 5,
    comment: 'Mô hình 3D RPLIDAR A1 và cụm bánh mâm xanh dương cực kỳ sát thực tế, tia quét SLAM rất trực quan.',
  },
  {
    projectIndex: 0,
    reviewerName: 'Trần Quốc Bảo (CLB Robotics)',
    stars: 5,
    comment: 'Điều khiển mượt, phần mô phỏng góc quay bánh đa hướng dưới gầm rất chuẩn.',
  },
  {
    projectIndex: 0,
    reviewerName: 'Nguyễn Thảo Vy',
    stars: 5,
    comment: 'Giao diện đẹp, chạy ổn định trên trình duyệt.',
  },
  {
    projectIndex: 1,
    reviewerName: 'Phạm Gia Huy (Kỹ sư Embedded)',
    stars: 5,
    comment: 'Thanh trượt phân rã Exploded View giúp nhìn rõ từng tầng trụ đồng M3 và hộp pin 18650.',
  },
  {
    projectIndex: 1,
    reviewerName: 'Đặng Minh Khôi',
    stars: 4,
    comment: 'Rất hữu ích để tra cứu kết cấu lắp đặt thực tế.',
  },
  {
    projectIndex: 2,
    reviewerName: 'Vũ Hải Đăng (Đội tuyển STEM)',
    stars: 5,
    comment: 'Tính toán vận tốc góc 2 bánh trái/phải chuẩn xác khi nhấn phím WASD.',
  },
  {
    projectIndex: 2,
    reviewerName: 'Hoàng Thanh Tùng',
    stars: 4,
    comment: 'Trải nghiệm lái thử thú vị và dễ hiểu.',
  },
];

let hasSeededOnce = false;

export async function getAllProjects() {
  try {
    await ensureDatabaseTables();
    let existing = await db
      .select()
      .from(projects)
      .orderBy(desc(projects.createdAt), desc(projects.id));

    if (existing.length === 0 && !hasSeededOnce) {
      hasSeededOnce = true;
      const inserted = await db
        .insert(projects)
        .values(
          INITIAL_JETBOT_PROJECTS.map((item, idx) => ({
            userId: null,
            title: item.title,
            author: item.author,
            webappUrl: item.webappUrl,
            thumbnailUrl: item.thumbnailUrl ?? null,
            description: item.description,
            features: item.features,
            likes: [28, 19, 24][idx] ?? 10,
          })),
        )
        .returning();

      existing = inserted;

      const byIdAsc = [...existing].sort((a, b) => a.id - b.id);
      const seedRows = INITIAL_SEED_RATINGS.map((r) => {
        const targetProj = byIdAsc[r.projectIndex] ?? byIdAsc[0];
        return {
          projectId: targetProj.id,
          reviewerName: r.reviewerName,
          stars: r.stars,
          comment: r.comment,
        };
      });
      await db.insert(projectRatings).values(seedRows);
    } else if (existing.length > 0) {
      hasSeededOnce = true;
    }

    const allRatings = await db
      .select()
      .from(projectRatings)
      .orderBy(desc(projectRatings.createdAt), desc(projectRatings.id));

    return existing.map((proj) => ({
      ...proj,
      reviews: allRatings.filter((r) => r.projectId === proj.id),
    }));
  } catch (error) {
    console.error('Database getAllProjects failed:', error);
    throw new Error('Failed to load showcase projects from database.', {
      cause: error,
    });
  }
}

export async function createProject(input: CreateProjectInput) {
  try {
    await ensureDatabaseTables();
    const inserted = await db
      .insert(projects)
      .values({
        userId: input.userId ?? null,
        title: input.title,
        author: input.author,
        webappUrl: input.webappUrl,
        thumbnailUrl: input.thumbnailUrl || null,
        description: input.description,
        features: input.features,
        likes: 1,
      })
      .returning();

    return {
      ...inserted[0],
      reviews: [],
    };
  } catch (error) {
    console.error('Database createProject failed:', error);
    throw new Error('Failed to save showcase project.', { cause: error });
  }
}

export async function deleteProject(projectId: number) {
  try {
    await ensureDatabaseTables();
    await db
      .delete(projectRatings)
      .where(eq(projectRatings.projectId, projectId));

    const deleted = await db
      .delete(projects)
      .where(eq(projects.id, projectId))
      .returning();

    return deleted[0] ?? null;
  } catch (error) {
    console.error('Database deleteProject failed:', error);
    throw new Error('Failed to delete showcase project.', { cause: error });
  }
}

export class DuplicateReviewerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateReviewerError';
  }
}

export async function rateProject(input: RateProjectInput) {
  try {
    await ensureDatabaseTables();
    const cleanName = input.reviewerName.trim().replace(/\s+/g, ' ');
    const clampedStars = Math.max(1, Math.min(5, Math.round(input.stars)));
    const cleanComment = input.comment?.trim() || null;

    // Check if this reviewerName already rated this project (case-insensitive match)
    const existingReviews = await db
      .select()
      .from(projectRatings)
      .where(eq(projectRatings.projectId, input.projectId));

    const matched = existingReviews.find(
      (r) =>
        r.reviewerName.trim().replace(/\s+/g, ' ').toLowerCase() ===
        cleanName.toLowerCase(),
    );

    if (matched) {
      throw new DuplicateReviewerError(
        `Tên "${cleanName}" đã đánh giá dự án này rồi. Mỗi tên chỉ được đánh giá 1 lần.`,
      );
    }

    await db.insert(projectRatings).values({
      projectId: input.projectId,
      reviewerName: cleanName,
      stars: clampedStars,
      comment: cleanComment,
    });

    const updatedReviews = await db
      .select()
      .from(projectRatings)
      .where(eq(projectRatings.projectId, input.projectId))
      .orderBy(desc(projectRatings.createdAt), desc(projectRatings.id));

    return updatedReviews;
  } catch (error) {
    if (error instanceof DuplicateReviewerError) {
      throw error;
    }
    console.error('Database rateProject failed:', error);
    throw new Error('Failed to save project rating.', { cause: error });
  }
}

export async function deleteProjectReview(
  projectId: number,
  reviewId: number,
  reviewerName?: string,
) {
  try {
    await ensureDatabaseTables();
    if (Number.isInteger(reviewId) && reviewId > 0) {
      await db
        .delete(projectRatings)
        .where(
          and(
            eq(projectRatings.id, reviewId),
            eq(projectRatings.projectId, projectId),
          ),
        );
    }
    if (reviewerName && reviewerName.trim()) {
      const existingReviews = await db
        .select()
        .from(projectRatings)
        .where(eq(projectRatings.projectId, projectId));
      const matched = existingReviews.find(
        (r) =>
          r.reviewerName.trim().toLowerCase() ===
          reviewerName.trim().toLowerCase(),
      );
      if (matched) {
        await db
          .delete(projectRatings)
          .where(eq(projectRatings.id, matched.id));
      }
    }

    const updatedReviews = await db
      .select()
      .from(projectRatings)
      .where(eq(projectRatings.projectId, projectId))
      .orderBy(desc(projectRatings.createdAt), desc(projectRatings.id));

    return updatedReviews;
  } catch (error) {
    console.error('Database deleteProjectReview failed:', error);
    throw new Error('Failed to delete project review.', { cause: error });
  }
}

export async function incrementProjectLikes(projectId: number) {
  try {
    await ensureDatabaseTables();
    const updated = await db
      .update(projects)
      .set({
        likes: sql`${projects.likes} + 1`,
      })
      .where(eq(projects.id, projectId))
      .returning();

    return updated[0] ?? null;
  } catch (error) {
    console.error('Database incrementProjectLikes failed:', error);
    throw new Error('Failed to update project evaluation.', { cause: error });
  }
}

export async function updateProjectThumbnail(
  projectId: number,
  thumbnailUrl: string | null,
) {
  try {
    await ensureDatabaseTables();
    const updated = await db
      .update(projects)
      .set({
        thumbnailUrl: thumbnailUrl || null,
      })
      .where(eq(projects.id, projectId))
      .returning();

    return updated[0] ?? null;
  } catch (error) {
    console.error('Database updateProjectThumbnail failed:', error);
    throw new Error('Failed to update project thumbnail.', { cause: error });
  }
}
