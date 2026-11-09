import type {
  ModerationCheckResult,
  ModerationConfig,
  ProjectReview,
  ShowcaseProject,
} from '../types.ts';

export const DEFAULT_MODERATION_CONFIG: ModerationConfig = {
  enabled: true,
  blockAdultNsfw: true,
  blockGamblingScam: true,
  blockProfanityViolence: true,
  blockSuspiciousUrls: true,
  hideFlaggedFromPublic: true,
  customBannedWords: [
    'web đen',
    'phim sex',
    'link sex',
    'nhà cái uy tín',
    'tài xỉu online',
    'hack tài khoản',
  ],
  blockedCount: 0,
  blockedLogs: [],
  updatedAt: new Date().toISOString(),
};

// 1. Adult / 18+ / Pornography keywords & domains
export const BUILTIN_ADULT_TERMS: string[] = [
  '18+',
  'khiêu dâm',
  'đồi trụy',
  'phim sex',
  'web sex',
  'ảnh sex',
  'clip sex',
  'làm tình',
  'kích dục',
  'gái gọi',
  'mại dâm',
  'khỏa thân',
  'phim người lớn',
  'phim cấp 3',
  'jav hd',
  'vlxx',
  'xvideos',
  'pornhub',
  'xnxx',
  'hentai',
  'onlyfans',
  'nsfw',
  'porn',
  'xxx',
  'camgirl',
  'redtube',
  'chaturbate',
  'stripchat',
];

// 2. Gambling / Betting / Scam keywords & domains
export const BUILTIN_GAMBLING_SCAM_TERMS: string[] = [
  'cờ bạc',
  'cá độ',
  'cá cược',
  'tài xỉu',
  'xóc đĩa',
  'lô đề',
  'soi cầu',
  'nhà cái',
  'nổ hũ',
  'bắn cá đổi thưởng',
  'game bài đổi thưởng',
  'casino online',
  'kubet',
  'f8bet',
  'hi88',
  'jun88',
  '789bet',
  'go88',
  'sunwin',
  'rikvip',
  'b52 club',
  'fb88',
  'w88',
  'm88',
  '188bet',
  'fun88',
  'vay nặng lãi',
  'tín dụng đen',
  'lừa đảo chiếm đoạt',
];

// 3. Profanity / Violence / Drugs / Hate Speech
export const BUILTIN_PROFANITY_VIOLENCE_TERMS: string[] = [
  'địt mẹ',
  'địt con mẹ',
  'đm mày',
  'đcm',
  'vãi lồn',
  'cái lồn',
  'con đĩ',
  'đĩ điếm',
  'con cặc',
  'cái cặc',
  'đầu buồi',
  'chó đẻ',
  'óc chó',
  'ngu lồn',
  'bố láo',
  'giết người',
  'chặt đầu',
  'khủng bố',
  'tự tử',
  'tự sát',
  'ma túy đá',
  'thuốc lắc',
  'heroin',
  '케타민',
  'motherfucker',
  'fuck you',
  'bitch',
  'whore',
  'kill yourself',
];

// 4. Suspicious / Malicious / Adult / Gambling URL domains
export const BUILTIN_SUSPICIOUS_URL_PATTERNS: string[] = [
  'pornhub.',
  'xvideos.',
  'xnxx.',
  'vlxx.',
  'sex.',
  'hentai.',
  'onlyfans.',
  'kubet',
  'f8bet',
  '789bet',
  'hi88',
  'jun88',
  'sunwin',
  'go88',
  'rikvip',
  'casino',
  'taixiu',
  'nhacai',
];

/**
 * Normalizes text for boundary-aware matching while neutralizing common
 * obfuscation tricks (repeated spaces, zero-width characters, dots between letters).
 */
function normalizeForScan(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[._\-*+|/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether a normalized text contains a banned term as a distinct word or phrase
 * so technical words (e.g. "assembly", "class", "document", "analysis") are never falsely flagged.
 */
function matchesTermInText(normalizedText: string, rawTerm: string): boolean {
  const term = normalizeForScan(rawTerm);
  if (!term) return false;

  // Special handling for "18+"
  if (rawTerm.trim() === '18+') {
    return /(?:^|\s|\[|\()18\s*\+(?:$|\s|\]|\))/i.test(rawTerm)
      ? /(?:^|\s|\[|\()18\s*\+(?:$|\s|\]|\))/i.test(normalizedText)
      : false;
  }

  // Use Unicode-aware word boundary matching
  const pattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(term)}(?:$|[^\\p{L}\\p{N}])`,
    'iu',
  );
  return pattern.test(normalizedText);
}

export function scanTextForSensitiveContent(
  text: string,
  fieldLabel: string,
  config: ModerationConfig = DEFAULT_MODERATION_CONFIG,
): ModerationCheckResult {
  if (!config.enabled || !text || !text.trim()) {
    return {
      blocked: false,
      category: '',
      matchedTerm: '',
      fieldLabel,
      reason: '',
    };
  }

  const rawLower = text.toLowerCase();
  const normalized = normalizeForScan(text);

  // Check explicit "18+" marker if adult filter is enabled
  if (
    config.blockAdultNsfw &&
    /(?:^|[^\p{L}\p{N}])18\s*\+(?:$|[^\p{L}\p{N}])/iu.test(rawLower)
  ) {
    return {
      blocked: true,
      category: 'Nội dung 18+ / Nhạy cảm',
      matchedTerm: '18+',
      fieldLabel,
      reason: `Trường "${fieldLabel}" chứa từ khóa nhạy cảm 18+ bị cấm ("18+").`,
    };
  }

  // 1. Check Host custom banned words first
  if (Array.isArray(config.customBannedWords)) {
    for (const customWord of config.customBannedWords) {
      const cleanWord = customWord.trim();
      if (!cleanWord) continue;
      if (
        matchesTermInText(normalized, cleanWord) ||
        (cleanWord.length >= 5 && rawLower.includes(cleanWord.toLowerCase()))
      ) {
        return {
          blocked: true,
          category: 'Từ khóa cấm do Host thiết lập',
          matchedTerm: cleanWord,
          fieldLabel,
          reason: `Trường "${fieldLabel}" chứa nội dung nằm trong danh sách cấm của Quản trị viên ("${cleanWord}").`,
        };
      }
    }
  }

  // 2. Check Adult / NSFW
  if (config.blockAdultNsfw) {
    for (const term of BUILTIN_ADULT_TERMS) {
      if (term === '18+') continue;
      if (matchesTermInText(normalized, term)) {
        return {
          blocked: true,
          category: 'Nội dung 18+ / Khiêu dâm (NSFW)',
          matchedTerm: term,
          fieldLabel,
          reason: `Trường "${fieldLabel}" chứa nội dung nhạy cảm 18+ / đồi trụy bị nghiêm cấm ("${term}").`,
        };
      }
    }
  }

  // 3. Check Gambling / Scam
  if (config.blockGamblingScam) {
    for (const term of BUILTIN_GAMBLING_SCAM_TERMS) {
      if (matchesTermInText(normalized, term)) {
        return {
          blocked: true,
          category: 'Cờ bạc / Cá độ / Lừa đảo',
          matchedTerm: term,
          fieldLabel,
          reason: `Trường "${fieldLabel}" chứa nội dung quảng cáo cờ bạc / cá độ / lừa đảo bị cấm ("${term}").`,
        };
      }
    }
  }

  // 4. Check Profanity / Violence / Drugs
  if (config.blockProfanityViolence) {
    for (const term of BUILTIN_PROFANITY_VIOLENCE_TERMS) {
      if (matchesTermInText(normalized, term)) {
        return {
          blocked: true,
          category: 'Ngôn từ tục tĩu / Bạo lực / Chất cấm',
          matchedTerm: term,
          fieldLabel,
          reason: `Trường "${fieldLabel}" chứa ngôn từ phản cảm, bạo lực hoặc vi phạm quy chuẩn học thuật ("${term}").`,
        };
      }
    }
  }

  return {
    blocked: false,
    category: '',
    matchedTerm: '',
    fieldLabel,
    reason: '',
  };
}

export function scanUrlForSensitiveContent(
  url: string | null | undefined,
  fieldLabel: string,
  config: ModerationConfig = DEFAULT_MODERATION_CONFIG,
): ModerationCheckResult {
  if (!config.enabled || !url || !url.trim()) {
    return {
      blocked: false,
      category: '',
      matchedTerm: '',
      fieldLabel,
      reason: '',
    };
  }

  // Skip base64 raster data URLs
  if (url.startsWith('data:image/')) {
    return {
      blocked: false,
      category: '',
      matchedTerm: '',
      fieldLabel,
      reason: '',
    };
  }

  const lowerUrl = url.toLowerCase();

  if (config.blockSuspiciousUrls) {
    for (const domainFragment of BUILTIN_SUSPICIOUS_URL_PATTERNS) {
      if (lowerUrl.includes(domainFragment)) {
        return {
          blocked: true,
          category: 'Tên miền nhạy cảm / Độc hại bị cấm',
          matchedTerm: domainFragment,
          fieldLabel,
          reason: `Đường dẫn tại "${fieldLabel}" trỏ tới trang web nhạy cảm hoặc bị cấm ("${domainFragment}").`,
        };
      }
    }
  }

  return scanTextForSensitiveContent(url, fieldLabel, config);
}

export function checkProjectSubmissionModeration(
  projectInput: {
    title: string;
    author: string;
    webappUrl: string;
    thumbnailUrl?: string | null;
    description: string;
  },
  config: ModerationConfig = DEFAULT_MODERATION_CONFIG,
): ModerationCheckResult {
  const fields: Array<{ value: string; label: string; isUrl?: boolean }> = [
    { value: projectInput.title, label: 'Tên dự án' },
    { value: projectInput.author, label: 'Tên tác giả / Nhóm' },
    { value: projectInput.description, label: 'Mô tả dự án' },
    { value: projectInput.webappUrl, label: 'URL Webapp', isUrl: true },
  ];

  if (projectInput.thumbnailUrl && !projectInput.thumbnailUrl.startsWith('data:image/')) {
    fields.push({
      value: projectInput.thumbnailUrl,
      label: 'Đường dẫn ảnh đại diện',
      isUrl: true,
    });
  }

  for (const field of fields) {
    const res = field.isUrl
      ? scanUrlForSensitiveContent(field.value, field.label, config)
      : scanTextForSensitiveContent(field.value, field.label, config);
    if (res.blocked) {
      return res;
    }
  }

  return {
    blocked: false,
    category: '',
    matchedTerm: '',
    fieldLabel: '',
    reason: '',
  };
}

export function checkReviewModeration(
  reviewInput: {
    reviewerName: string;
    comment?: string | null;
  },
  config: ModerationConfig = DEFAULT_MODERATION_CONFIG,
): ModerationCheckResult {
  const nameCheck = scanTextForSensitiveContent(
    reviewInput.reviewerName,
    'Tên người đánh giá',
    config,
  );
  if (nameCheck.blocked) return nameCheck;

  if (reviewInput.comment) {
    const commentCheck = scanTextForSensitiveContent(
      reviewInput.comment,
      'Nội dung nhận xét',
      config,
    );
    if (commentCheck.blocked) return commentCheck;
  }

  return {
    blocked: false,
    category: '',
    matchedTerm: '',
    fieldLabel: '',
    reason: '',
  };
}

export function inspectProjectSensitivity(
  project: ShowcaseProject,
  config: ModerationConfig = DEFAULT_MODERATION_CONFIG,
): {
  projectFlagged: ModerationCheckResult;
  flaggedReviews: Array<{ review: ProjectReview; check: ModerationCheckResult }>;
} {
  const projectFlagged = checkProjectSubmissionModeration(
    {
      title: project.title,
      author: project.author,
      webappUrl: project.webappUrl,
      thumbnailUrl: project.thumbnailUrl,
      description: project.description,
    },
    config,
  );

  const flaggedReviews: Array<{
    review: ProjectReview;
    check: ModerationCheckResult;
  }> = [];

  if (Array.isArray(project.reviews)) {
    for (const review of project.reviews) {
      const check = checkReviewModeration(
        {
          reviewerName: review.reviewerName,
          comment: review.comment,
        },
        config,
      );
      if (check.blocked) {
        flaggedReviews.push({ review, check });
      }
    }
  }

  return { projectFlagged, flaggedReviews };
}
