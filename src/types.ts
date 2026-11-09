export type FeatureKey =
  | 'model_3d'
  | 'control_sim'
  | 'assembly_guide'
  | 'component_specs';

export type FilterKey = 'all' | FeatureKey;

export interface ProjectReview {
  id: number;
  projectId: number;
  reviewerName: string;
  stars: number; // 1 to 5
  comment?: string | null;
  createdAt?: string;
}

export interface ShowcaseProject {
  id: number;
  userId?: number | null;
  title: string;
  author: string;
  webappUrl: string;
  thumbnailUrl?: string | null;
  description: string;
  features: FeatureKey[];
  likes: number;
  reviews?: ProjectReview[];
  createdAt?: string;
}

export interface JetBotComponentSpec {
  id: string;
  partKey: string;
  name: string;
  category: string;
  specSummary: string;
  detail: string;
  powerOrInterface: string;
}

export interface AssemblyStep {
  stepNumber: number;
  title: string;
  duration: string;
  tools: string;
  instruction: string;
  partKey: string;
  explodedLevel: number;
}

export interface JetBotTelemetry {
  linearVelocity: number;
  angularVelocity: number;
  leftRpm: number;
  rightRpm: number;
  posX: number;
  posZ: number;
  headingDeg: number;
  selectedPartKey: string | null;
}

export interface MusicTrack {
  id: number;
  title: string;
  artist: string;
  sourceType: 'youtube' | 'audio';
  url: string;
  youtubeId?: string | null;
  addedBy?: string | null;
  createdAt?: string;
}

export interface YouTubeSearchResult {
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
  duration?: string;
  url: string;
}

export interface MusicBroadcastState {
  currentTrackId: number;
  currentTrack: MusicTrack;
  playlist: MusicTrack[];
  isPlaying: boolean;
  updatedAt: string;
  broadcastBy?: string | null;
}

export interface BlockedContentLog {
  id: number;
  targetType: 'project' | 'review';
  summary: string;
  reason: string;
  matchedTerm: string;
  category: string;
  createdAt: string;
}

export interface ModerationConfig {
  enabled: boolean;
  blockAdultNsfw: boolean;
  blockGamblingScam: boolean;
  blockProfanityViolence: boolean;
  blockSuspiciousUrls: boolean;
  hideFlaggedFromPublic: boolean;
  customBannedWords: string[];
  blockedCount: number;
  blockedLogs: BlockedContentLog[];
  updatedAt: string;
}

export interface ModerationCheckResult {
  blocked: boolean;
  category: string;
  matchedTerm: string;
  fieldLabel: string;
  reason: string;
}
