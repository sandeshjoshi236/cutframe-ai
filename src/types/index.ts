export type UserRole = 'user' | 'admin';
export type PlanTier = 'free' | 'pro' | 'business';
export type AspectRatio = '9:16' | '16:9' | '1:1';
export type ExportResolution = '720p' | '1080p' | '4k';

export type ProjectStatus =
  | 'draft'
  | 'uploading'
  | 'queued'
  | 'processing'
  | 'completed'
  | 'failed';

export type JobStatus =
  | 'queued'
  | 'extracting_audio'
  | 'transcribing'
  | 'analyzing'
  | 'clipping'
  | 'completed'
  | 'failed';

export type CaptionPreset =
  | 'bold_impact'
  | 'clean_subtitle'
  | 'kinetic_highlight'
  | 'studio_minimal';

export interface CaptionStyle {
  preset: CaptionPreset;
  fontFamily: string;
  fontSize: number;
  textColor: string;
  highlightColor: string;
  backgroundColor: string;
  backgroundOpacity: number;
  positionY: number; // 10 (top) to 92 (bottom)
  uppercase: boolean;
  showBackground: boolean;
  animated: boolean;
}

export interface WordTiming {
  word: string;
  start: number;
  end: number;
  highlight?: boolean;
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  speaker?: string;
  words?: WordTiming[];
}

export interface ScoreBreakdown {
  hookStrength: number;
  contentClarity: number;
  emotionalEngagement: number;
  standaloneContext: number;
  pacingInterest: number;
  durationFit: number;
}

export interface UserProfile {
  id: string;
  firebaseUid: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  role: UserRole;
  createdAt: string;
}

export interface SubscriptionInfo {
  id: string;
  plan: PlanTier;
  status: string;
  monthlyCredits: number;
  maxClipsPerProject: number;
  maxExportResolution: ExportResolution;
  currentPeriodEnd: string | null;
}

export interface CreditBalance {
  balance: number;
  totalUsed: number;
  totalGranted: number;
  updatedAt: string;
}

export interface CreditTransaction {
  id: string;
  projectId: string | null;
  amount: number;
  reason: string;
  createdAt: string;
}

export interface UploadedVideoInfo {
  id: string;
  projectId: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  streamUrl?: string;
  uploadedAt: string;
}

export interface ClipItem {
  id: string;
  projectId: string;
  title: string;
  hookText: string;
  reasoning: string;
  startTime: number;
  endTime: number;
  durationSec: number;
  viralScore: number;
  scoreBreakdown: ScoreBreakdown;
  aspectRatio: AspectRatio;
  cropXPercent: number;
  cropYPercent: number;
  captionStyle: CaptionStyle;
  transcriptSegment: TranscriptSegment[];
  status: 'ready' | 'rendering' | 'failed';
  exportResolution: ExportResolution;
  streamUrl?: string;
  thumbnailUrl?: string;
  exportUrl?: string;
  srtUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProcessingJobInfo {
  id: string;
  projectId: string;
  status: JobStatus;
  progress: number;
  currentStep: string;
  logMessages: Array<{ time: string; message: string }>;
  creditsDeducted: boolean;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface ProjectItem {
  id: string;
  title: string;
  description: string | null;
  status: ProjectStatus;
  sourceDurationSec: number;
  creditCost: number;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  video?: UploadedVideoInfo | null;
  latestJob?: ProcessingJobInfo | null;
  clipCount?: number;
  thumbnailUrl?: string | null;
}

export interface ProjectDetail extends ProjectItem {
  video: UploadedVideoInfo | null;
  transcript: {
    id: string;
    language: string;
    fullText: string;
    segments: TranscriptSegment[];
    modelUsed: string;
  } | null;
  clips: ClipItem[];
  latestJob: ProcessingJobInfo | null;
}

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  preset: 'kinetic_highlight',
  fontFamily: 'DM Sans',
  fontSize: 22,
  textColor: '#FFFFFF',
  highlightColor: '#F97316',
  backgroundColor: '#0C0C0E',
  backgroundOpacity: 0.72,
  positionY: 78,
  uppercase: false,
  showBackground: true,
  animated: true,
};

export const PLAN_CATALOG: Record<
  PlanTier,
  {
    name: string;
    audience: string;
    priceLabel: string;
    monthlyCredits: number;
    maxClipsPerProject: number;
    maxUploadMb: number;
    maxExportResolution: ExportResolution;
    features: string[];
  }
> = {
  free: {
    name: 'Free',
    audience: 'For individual creators testing AI clipping',
    priceLabel: '$0 / month',
    monthlyCredits: 30,
    maxClipsPerProject: 4,
    maxUploadMb: 250,
    maxExportResolution: '720p',
    features: [
      '30 processing credits included',
      'Up to 4 AI clips per project',
      'Standard 720p MP4 export',
      'Auto-reframing to 9:16, 16:9, and 1:1',
    ],
  },
  pro: {
    name: 'Pro',
    audience: 'For weekly podcasters and video producers',
    priceLabel: '$24 / month',
    monthlyCredits: 240,
    maxClipsPerProject: 8,
    maxUploadMb: 500,
    maxExportResolution: '1080p',
    features: [
      '240 processing credits per month',
      'Up to 8 AI clips per project',
      'Full HD 1080p MP4 export with burned captions',
      'All caption presets and word highlight controls',
    ],
  },
  business: {
    name: 'Business',
    audience: 'For agencies and multi-show media teams',
    priceLabel: '$69 / month',
    monthlyCredits: 750,
    maxClipsPerProject: 12,
    maxUploadMb: 500,
    maxExportResolution: '4k',
    features: [
      '750 processing credits per month',
      'Up to 12 AI clips per project',
      'Up to 4K MP4 export resolution',
      'Priority job queue and batch ZIP downloads',
    ],
  },
};
