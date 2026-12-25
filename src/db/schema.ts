import { relations } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  AspectRatio,
  CaptionStyle,
  ExportResolution,
  JobStatus,
  PlanTier,
  ProjectStatus,
  ScoreBreakdown,
  TranscriptSegment,
  UserRole,
} from '../types/index.ts';

export const profiles = pgTable(
  'profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    firebaseUid: text('firebase_uid').notNull().unique(),
    email: text('email').notNull(),
    fullName: text('full_name'),
    avatarUrl: text('avatar_url'),
    role: text('role').$type<UserRole>().notNull().default('user'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('profiles_email_idx').on(table.email)],
);

export const subscriptions = pgTable('subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(),
  profileId: uuid('profile_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  plan: text('plan').$type<PlanTier>().notNull().default('free'),
  status: text('status').notNull().default('active'),
  monthlyCredits: integer('monthly_credits').notNull().default(30),
  maxClipsPerProject: integer('max_clips_per_project').notNull().default(4),
  maxExportResolution: text('max_export_resolution')
    .$type<ExportResolution>()
    .notNull()
    .default('720p'),
  stripeCustomerId: text('stripe_customer_id'),
  currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const usageCredits = pgTable('usage_credits', {
  id: uuid('id').defaultRandom().primaryKey(),
  profileId: uuid('profile_id')
    .references(() => profiles.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  balance: integer('balance').notNull().default(30),
  totalUsed: integer('total_used').notNull().default(0),
  totalGranted: integer('total_granted').notNull().default(30),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status').$type<ProjectStatus>().notNull().default('draft'),
    sourceDurationSec: numeric('source_duration_sec', { precision: 10, scale: 2 })
      .notNull()
      .default('0'),
    creditCost: integer('credit_cost').notNull().default(0),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('projects_profile_id_idx').on(table.profileId),
    index('projects_status_idx').on(table.status),
  ],
);

export const creditTransactions = pgTable(
  'credit_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    amount: integer('amount').notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('credit_tx_profile_id_idx').on(table.profileId)],
);

export const uploadedVideos = pgTable(
  'uploaded_videos',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .references(() => projects.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    originalFilename: text('original_filename').notNull(),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    durationSec: numeric('duration_sec', { precision: 10, scale: 2 }).notNull().default('0'),
    width: integer('width').notNull().default(0),
    height: integer('height').notNull().default(0),
    fps: numeric('fps', { precision: 6, scale: 2 }).notNull().default('30'),
    hasAudio: boolean('has_audio').notNull().default(true),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('uploaded_videos_profile_id_idx').on(table.profileId)],
);

export const transcripts = pgTable('transcripts', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  language: text('language').notNull().default('en'),
  fullText: text('full_text').notNull(),
  segments: jsonb('segments').$type<TranscriptSegment[]>().notNull().default([]),
  modelUsed: text('model_used').notNull().default('gemini-3.5-transcribe'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const clips = pgTable(
  'clips',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .references(() => projects.id, { onDelete: 'cascade' })
      .notNull(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    hookText: text('hook_text').notNull(),
    reasoning: text('reasoning').notNull().default(''),
    startTime: numeric('start_time', { precision: 10, scale: 2 }).notNull(),
    endTime: numeric('end_time', { precision: 10, scale: 2 }).notNull(),
    durationSec: numeric('duration_sec', { precision: 10, scale: 2 }).notNull(),
    viralScore: integer('viral_score').notNull().default(0),
    scoreBreakdown: jsonb('score_breakdown').$type<ScoreBreakdown>().notNull(),
    aspectRatio: text('aspect_ratio').$type<AspectRatio>().notNull().default('9:16'),
    cropXPercent: numeric('crop_x_percent', { precision: 5, scale: 2 }).notNull().default('50'),
    cropYPercent: numeric('crop_y_percent', { precision: 5, scale: 2 }).notNull().default('50'),
    captionStyle: jsonb('caption_style').$type<CaptionStyle>().notNull(),
    transcriptSegment: jsonb('transcript_segment')
      .$type<TranscriptSegment[]>()
      .notNull()
      .default([]),
    storageKey: text('storage_key'),
    exportKey: text('export_key'),
    thumbnailKey: text('thumbnail_key'),
    status: text('status').$type<'ready' | 'rendering' | 'failed'>().notNull().default('ready'),
    exportResolution: text('export_resolution')
      .$type<ExportResolution>()
      .notNull()
      .default('720p'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('clips_project_id_idx').on(table.projectId),
    index('clips_profile_id_idx').on(table.profileId),
  ],
);

export const processingJobs = pgTable(
  'processing_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .references(() => projects.id, { onDelete: 'cascade' })
      .notNull(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    status: text('status').$type<JobStatus>().notNull().default('queued'),
    progress: integer('progress').notNull().default(0),
    currentStep: text('current_step').notNull().default('Queued'),
    logMessages: jsonb('log_messages')
      .$type<Array<{ time: string; message: string }>>()
      .notNull()
      .default([]),
    creditsDeducted: boolean('credits_deducted').notNull().default(false),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('processing_jobs_project_id_idx').on(table.projectId),
    index('processing_jobs_profile_id_idx').on(table.profileId),
    index('processing_jobs_status_idx').on(table.status),
  ],
);

export const profilesRelations = relations(profiles, ({ one, many }) => ({
  subscription: one(subscriptions, {
    fields: [profiles.id],
    references: [subscriptions.profileId],
  }),
  credits: one(usageCredits, {
    fields: [profiles.id],
    references: [usageCredits.profileId],
  }),
  projects: many(projects),
  clips: many(clips),
  jobs: many(processingJobs),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(profiles, {
    fields: [projects.profileId],
    references: [profiles.id],
  }),
  video: one(uploadedVideos, {
    fields: [projects.id],
    references: [uploadedVideos.projectId],
  }),
  transcript: one(transcripts, {
    fields: [projects.id],
    references: [transcripts.projectId],
  }),
  clips: many(clips),
  jobs: many(processingJobs),
}));
