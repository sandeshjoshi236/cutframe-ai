import { and, count, desc, eq, gte, sql, sum } from 'drizzle-orm';
import { db } from './index.ts';
import {
  clips,
  creditTransactions,
  processingJobs,
  profiles,
  projects,
  subscriptions,
  transcripts,
  uploadedVideos,
  usageCredits,
} from './schema.ts';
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

const INITIAL_CREDITS = 30;
const INITIAL_ADMIN_EMAIL = (process.env['ADMIN_EMAIL'] || '').trim().toLowerCase();

function wrapDbError(context: string, error: unknown): never {
  console.error(`Database error (${context}):`, error);
  throw new Error('Database operation failed. Please try again later.', { cause: error });
}

export async function upsertProfileFromAuth(params: {
  firebaseUid: string;
  email: string;
  fullName?: string | null;
  avatarUrl?: string | null;
}) {
  try {
    const normalizedEmail = params.email.trim().toLowerCase();
    const shouldBeAdmin = Boolean(INITIAL_ADMIN_EMAIL && normalizedEmail === INITIAL_ADMIN_EMAIL);

    // Check if any admin exists; if ADMIN_EMAIL isn't set, allow the first registered user? No, stay strict: only explicit ADMIN_EMAIL or manually promoted DB role.
    const existing = await db
      .select()
      .from(profiles)
      .where(eq(profiles.firebaseUid, params.firebaseUid))
      .limit(1);

    let profile;
    if (existing.length > 0) {
      const updates: Partial<typeof profiles.$inferInsert> = {
        email: params.email,
        updatedAt: new Date(),
      };
      if (params.fullName && !existing[0].fullName) {
        updates.fullName = params.fullName;
      }
      if (params.avatarUrl) {
        updates.avatarUrl = params.avatarUrl;
      }
      if (shouldBeAdmin && existing[0].role !== 'admin') {
        updates.role = 'admin';
      }
      const updated = await db
        .update(profiles)
        .set(updates)
        .where(eq(profiles.id, existing[0].id))
        .returning();
      profile = updated[0];
    } else {
      const inserted = await db
        .insert(profiles)
        .values({
          firebaseUid: params.firebaseUid,
          email: params.email,
          fullName: params.fullName ?? null,
          avatarUrl: params.avatarUrl ?? null,
          role: shouldBeAdmin ? 'admin' : 'user',
        })
        .onConflictDoUpdate({
          target: profiles.firebaseUid,
          set: { email: params.email, updatedAt: new Date() },
        })
        .returning();
      profile = inserted[0];
    }

    // Ensure subscription & credit wallet exist atomically
    await db
      .insert(subscriptions)
      .values({
        profileId: profile.id,
        plan: 'free',
        status: 'active',
        monthlyCredits: INITIAL_CREDITS,
        maxClipsPerProject: 4,
        maxExportResolution: '720p',
      })
      .onConflictDoNothing();

    const creditRows = await db
      .insert(usageCredits)
      .values({
        profileId: profile.id,
        balance: INITIAL_CREDITS,
        totalUsed: 0,
        totalGranted: INITIAL_CREDITS,
      })
      .onConflictDoNothing()
      .returning();

    if (creditRows.length > 0) {
      await db.insert(creditTransactions).values({
        profileId: profile.id,
        amount: INITIAL_CREDITS,
        reason: 'Welcome credits granted (Free plan)',
      });
    }

    return profile;
  } catch (error) {
    wrapDbError('upsertProfileFromAuth', error);
  }
}

export async function getAccountBundle(profileId: string) {
  try {
    const [profileRow] = await db.select().from(profiles).where(eq(profiles.id, profileId)).limit(1);
    const [subRow] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.profileId, profileId))
      .limit(1);
    const [creditRow] = await db
      .select()
      .from(usageCredits)
      .where(eq(usageCredits.profileId, profileId))
      .limit(1);
    const txRows = await db
      .select()
      .from(creditTransactions)
      .where(eq(creditTransactions.profileId, profileId))
      .orderBy(desc(creditTransactions.createdAt))
      .limit(20);
    const [projectCount] = await db
      .select({ total: count() })
      .from(projects)
      .where(eq(projects.profileId, profileId));
    const [clipCount] = await db
      .select({ total: count() })
      .from(clips)
      .where(eq(clips.profileId, profileId));

    return {
      profile: profileRow,
      subscription: subRow,
      credits: creditRow,
      transactions: txRows,
      stats: {
        totalProjects: Number(projectCount?.total ?? 0),
        totalClips: Number(clipCount?.total ?? 0),
      },
    };
  } catch (error) {
    wrapDbError('getAccountBundle', error);
  }
}

export async function updateProfileName(profileId: string, fullName: string) {
  try {
    const [row] = await db
      .update(profiles)
      .set({ fullName, updatedAt: new Date() })
      .where(eq(profiles.id, profileId))
      .returning();
    return row;
  } catch (error) {
    wrapDbError('updateProfileName', error);
  }
}

export async function createProject(params: {
  profileId: string;
  title: string;
  description?: string | null;
  status?: ProjectStatus;
}) {
  try {
    const [row] = await db
      .insert(projects)
      .values({
        profileId: params.profileId,
        title: params.title,
        description: params.description ?? null,
        status: params.status ?? 'draft',
      })
      .returning();
    return row;
  } catch (error) {
    wrapDbError('createProject', error);
  }
}

export async function listProjectsForProfile(profileId: string) {
  try {
    const rows = await db
      .select()
      .from(projects)
      .where(eq(projects.profileId, profileId))
      .orderBy(desc(projects.createdAt));

    const results = await Promise.all(
      rows.map(async (project) => {
        const [video] = await db
          .select()
          .from(uploadedVideos)
          .where(eq(uploadedVideos.projectId, project.id))
          .limit(1);
        const [latestJob] = await db
          .select()
          .from(processingJobs)
          .where(eq(processingJobs.projectId, project.id))
          .orderBy(desc(processingJobs.createdAt))
          .limit(1);
        const [clipStats] = await db
          .select({ total: count() })
          .from(clips)
          .where(eq(clips.projectId, project.id));
        const [firstClip] = await db
          .select({ thumbnailKey: clips.thumbnailKey })
          .from(clips)
          .where(eq(clips.projectId, project.id))
          .orderBy(desc(clips.viralScore))
          .limit(1);

        return {
          ...project,
          video: video ?? null,
          latestJob: latestJob ?? null,
          clipCount: Number(clipStats?.total ?? 0),
          firstThumbnailKey: firstClip?.thumbnailKey ?? null,
        };
      }),
    );

    return results;
  } catch (error) {
    wrapDbError('listProjectsForProfile', error);
  }
}

export async function getProjectOwned(projectId: string, profileId: string) {
  try {
    const [row] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.profileId, profileId)))
      .limit(1);
    return row ?? null;
  } catch (error) {
    wrapDbError('getProjectOwned', error);
  }
}

export async function getProjectDetailOwned(projectId: string, profileId: string) {
  try {
    const project = await getProjectOwned(projectId, profileId);
    if (!project) return null;

    const [video] = await db
      .select()
      .from(uploadedVideos)
      .where(eq(uploadedVideos.projectId, projectId))
      .limit(1);
    const [transcript] = await db
      .select()
      .from(transcripts)
      .where(eq(transcripts.projectId, projectId))
      .limit(1);
    const clipRows = await db
      .select()
      .from(clips)
      .where(and(eq(clips.projectId, projectId), eq(clips.profileId, profileId)))
      .orderBy(desc(clips.viralScore), desc(clips.createdAt));
    const [latestJob] = await db
      .select()
      .from(processingJobs)
      .where(eq(processingJobs.projectId, projectId))
      .orderBy(desc(processingJobs.createdAt))
      .limit(1);

    return {
      project,
      video: video ?? null,
      transcript: transcript ?? null,
      clips: clipRows,
      latestJob: latestJob ?? null,
    };
  } catch (error) {
    wrapDbError('getProjectDetailOwned', error);
  }
}

export async function saveUploadedVideoRecord(params: {
  projectId: string;
  profileId: string;
  originalFilename: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}) {
  try {
    const [video] = await db
      .insert(uploadedVideos)
      .values({
        projectId: params.projectId,
        profileId: params.profileId,
        originalFilename: params.originalFilename,
        storageKey: params.storageKey,
        mimeType: params.mimeType,
        sizeBytes: params.sizeBytes,
        durationSec: params.durationSec.toFixed(2),
        width: params.width,
        height: params.height,
        fps: params.fps.toFixed(2),
        hasAudio: params.hasAudio,
      })
      .onConflictDoUpdate({
        target: uploadedVideos.projectId,
        set: {
          originalFilename: params.originalFilename,
          storageKey: params.storageKey,
          mimeType: params.mimeType,
          sizeBytes: params.sizeBytes,
          durationSec: params.durationSec.toFixed(2),
          width: params.width,
          height: params.height,
          fps: params.fps.toFixed(2),
          hasAudio: params.hasAudio,
          uploadedAt: new Date(),
        },
      })
      .returning();

    await db
      .update(projects)
      .set({
        sourceDurationSec: params.durationSec.toFixed(2),
        status: 'draft',
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, params.projectId), eq(projects.profileId, params.profileId)));

    return video;
  } catch (error) {
    wrapDbError('saveUploadedVideoRecord', error);
  }
}

export async function createProcessingJob(projectId: string, profileId: string) {
  try {
    const [job] = await db
      .insert(processingJobs)
      .values({
        projectId,
        profileId,
        status: 'queued',
        progress: 2,
        currentStep: 'Queued for processing',
        logMessages: [{ time: new Date().toISOString(), message: 'Job queued.' }],
        startedAt: new Date(),
      })
      .returning();

    await db
      .update(projects)
      .set({ status: 'queued', errorMessage: null, updatedAt: new Date() })
      .where(eq(projects.id, projectId));

    return job;
  } catch (error) {
    wrapDbError('createProcessingJob', error);
  }
}

export async function updateProcessingJob(
  jobId: string,
  updates: {
    status?: JobStatus;
    progress?: number;
    currentStep?: string;
    logMessage?: string;
    creditsDeducted?: boolean;
    errorMessage?: string | null;
    completed?: boolean;
  },
) {
  try {
    const [current] = await db
      .select()
      .from(processingJobs)
      .where(eq(processingJobs.id, jobId))
      .limit(1);
    if (!current) return null;

    const logs = Array.isArray(current.logMessages) ? [...current.logMessages] : [];
    if (updates.logMessage) {
      logs.push({ time: new Date().toISOString(), message: updates.logMessage });
    }

    const [updated] = await db
      .update(processingJobs)
      .set({
        status: updates.status ?? current.status,
        progress: updates.progress ?? current.progress,
        currentStep: updates.currentStep ?? current.currentStep,
        logMessages: logs,
        creditsDeducted: updates.creditsDeducted ?? current.creditsDeducted,
        errorMessage:
          updates.errorMessage !== undefined ? updates.errorMessage : current.errorMessage,
        completedAt: updates.completed ? new Date() : current.completedAt,
      })
      .where(eq(processingJobs.id, jobId))
      .returning();

    if (updates.status === 'completed' || updates.status === 'failed') {
      await db
        .update(projects)
        .set({
          status: updates.status,
          errorMessage: updates.status === 'failed' ? updates.errorMessage ?? 'Processing failed' : null,
          updatedAt: new Date(),
        })
        .where(eq(projects.id, current.projectId));
    } else if (updates.status) {
      await db
        .update(projects)
        .set({ status: 'processing', updatedAt: new Date() })
        .where(eq(projects.id, current.projectId));
    }

    return updated;
  } catch (error) {
    wrapDbError('updateProcessingJob', error);
  }
}

export async function getJobOwned(jobId: string, profileId: string) {
  try {
    const [job] = await db
      .select()
      .from(processingJobs)
      .where(and(eq(processingJobs.id, jobId), eq(processingJobs.profileId, profileId)))
      .limit(1);
    return job ?? null;
  } catch (error) {
    wrapDbError('getJobOwned', error);
  }
}

export async function saveTranscript(params: {
  projectId: string;
  language: string;
  fullText: string;
  segments: TranscriptSegment[];
  modelUsed: string;
}) {
  try {
    const [row] = await db
      .insert(transcripts)
      .values({
        projectId: params.projectId,
        language: params.language,
        fullText: params.fullText,
        segments: params.segments,
        modelUsed: params.modelUsed,
      })
      .onConflictDoUpdate({
        target: transcripts.projectId,
        set: {
          language: params.language,
          fullText: params.fullText,
          segments: params.segments,
          modelUsed: params.modelUsed,
          createdAt: new Date(),
        },
      })
      .returning();
    return row;
  } catch (error) {
    wrapDbError('saveTranscript', error);
  }
}

export async function deductCreditsAtomically(params: {
  profileId: string;
  projectId: string;
  amount: number;
  reason: string;
}): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      const updated = await tx
        .update(usageCredits)
        .set({
          balance: sql`${usageCredits.balance} - ${params.amount}`,
          totalUsed: sql`${usageCredits.totalUsed} + ${params.amount}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(usageCredits.profileId, params.profileId),
            gte(usageCredits.balance, params.amount),
          ),
        )
        .returning();

      if (updated.length === 0) {
        return false;
      }

      await tx.insert(creditTransactions).values({
        profileId: params.profileId,
        projectId: params.projectId,
        amount: -params.amount,
        reason: params.reason,
      });

      await tx
        .update(projects)
        .set({ creditCost: params.amount, updatedAt: new Date() })
        .where(eq(projects.id, params.projectId));

      return true;
    });
  } catch (error) {
    wrapDbError('deductCreditsAtomically', error);
  }
}

export async function deleteClipsForProject(projectId: string, profileId: string) {
  try {
    return await db
      .delete(clips)
      .where(and(eq(clips.projectId, projectId), eq(clips.profileId, profileId)))
      .returning({
        storageKey: clips.storageKey,
        exportKey: clips.exportKey,
        thumbnailKey: clips.thumbnailKey,
      });
  } catch (error) {
    wrapDbError('deleteClipsForProject', error);
  }
}

export async function createClipRecord(params: {
  projectId: string;
  profileId: string;
  title: string;
  hookText: string;
  reasoning: string;
  startTime: number;
  endTime: number;
  viralScore: number;
  scoreBreakdown: ScoreBreakdown;
  aspectRatio: AspectRatio;
  cropXPercent: number;
  cropYPercent: number;
  captionStyle: CaptionStyle;
  transcriptSegment: TranscriptSegment[];
  storageKey: string | null;
  thumbnailKey: string | null;
  exportResolution: ExportResolution;
}) {
  try {
    const durationSec = Math.max(0.5, params.endTime - params.startTime);
    const [row] = await db
      .insert(clips)
      .values({
        projectId: params.projectId,
        profileId: params.profileId,
        title: params.title,
        hookText: params.hookText,
        reasoning: params.reasoning,
        startTime: params.startTime.toFixed(2),
        endTime: params.endTime.toFixed(2),
        durationSec: durationSec.toFixed(2),
        viralScore: Math.max(0, Math.min(100, Math.round(params.viralScore))),
        scoreBreakdown: params.scoreBreakdown,
        aspectRatio: params.aspectRatio,
        cropXPercent: params.cropXPercent.toFixed(2),
        cropYPercent: params.cropYPercent.toFixed(2),
        captionStyle: params.captionStyle,
        transcriptSegment: params.transcriptSegment,
        storageKey: params.storageKey,
        thumbnailKey: params.thumbnailKey,
        exportResolution: params.exportResolution,
        status: 'ready',
      })
      .returning();
    return row;
  } catch (error) {
    wrapDbError('createClipRecord', error);
  }
}

export async function getClipOwned(clipId: string, profileId: string) {
  try {
    const [row] = await db
      .select()
      .from(clips)
      .where(and(eq(clips.id, clipId), eq(clips.profileId, profileId)))
      .limit(1);
    return row ?? null;
  } catch (error) {
    wrapDbError('getClipOwned', error);
  }
}

export async function getClipsForProjectOwned(projectId: string, profileId: string) {
  try {
    return await db
      .select()
      .from(clips)
      .where(and(eq(clips.projectId, projectId), eq(clips.profileId, profileId)))
      .orderBy(desc(clips.viralScore), desc(clips.createdAt));
  } catch (error) {
    wrapDbError('getClipsForProjectOwned', error);
  }
}

export async function updateClipOwned(
  clipId: string,
  profileId: string,
  updates: {
    title?: string;
    hookText?: string;
    startTime?: number;
    endTime?: number;
    aspectRatio?: AspectRatio;
    cropXPercent?: number;
    cropYPercent?: number;
    captionStyle?: CaptionStyle;
    transcriptSegment?: TranscriptSegment[];
    exportResolution?: ExportResolution;
    storageKey?: string | null;
    exportKey?: string | null;
    thumbnailKey?: string | null;
    status?: 'ready' | 'rendering' | 'failed';
  },
) {
  try {
    const existing = await getClipOwned(clipId, profileId);
    if (!existing) return null;

    const nextStart = updates.startTime ?? Number(existing.startTime);
    const nextEnd = updates.endTime ?? Number(existing.endTime);
    const durationSec = Math.max(0.5, nextEnd - nextStart);

    const [updated] = await db
      .update(clips)
      .set({
        title: updates.title ?? existing.title,
        hookText: updates.hookText ?? existing.hookText,
        startTime: nextStart.toFixed(2),
        endTime: nextEnd.toFixed(2),
        durationSec: durationSec.toFixed(2),
        aspectRatio: updates.aspectRatio ?? existing.aspectRatio,
        cropXPercent:
          updates.cropXPercent !== undefined
            ? updates.cropXPercent.toFixed(2)
            : existing.cropXPercent,
        cropYPercent:
          updates.cropYPercent !== undefined
            ? updates.cropYPercent.toFixed(2)
            : existing.cropYPercent,
        captionStyle: updates.captionStyle ?? existing.captionStyle,
        transcriptSegment: updates.transcriptSegment ?? existing.transcriptSegment,
        exportResolution: updates.exportResolution ?? existing.exportResolution,
        storageKey: updates.storageKey !== undefined ? updates.storageKey : existing.storageKey,
        exportKey: updates.exportKey !== undefined ? updates.exportKey : existing.exportKey,
        thumbnailKey:
          updates.thumbnailKey !== undefined ? updates.thumbnailKey : existing.thumbnailKey,
        status: updates.status ?? existing.status,
        updatedAt: new Date(),
      })
      .where(and(eq(clips.id, clipId), eq(clips.profileId, profileId)))
      .returning();

    return updated;
  } catch (error) {
    wrapDbError('updateClipOwned', error);
  }
}

export async function deleteProjectOwned(projectId: string, profileId: string) {
  try {
    const [video] = await db
      .select({ storageKey: uploadedVideos.storageKey })
      .from(uploadedVideos)
      .where(and(eq(uploadedVideos.projectId, projectId), eq(uploadedVideos.profileId, profileId)))
      .limit(1);

    const clipFiles = await db
      .select({
        storageKey: clips.storageKey,
        exportKey: clips.exportKey,
        thumbnailKey: clips.thumbnailKey,
      })
      .from(clips)
      .where(and(eq(clips.projectId, projectId), eq(clips.profileId, profileId)));

    const deleted = await db
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.profileId, profileId)))
      .returning({ id: projects.id });

    if (deleted.length === 0) return null;

    const keys: string[] = [];
    if (video?.storageKey) keys.push(video.storageKey);
    for (const c of clipFiles) {
      if (c.storageKey) keys.push(c.storageKey);
      if (c.exportKey) keys.push(c.exportKey);
      if (c.thumbnailKey) keys.push(c.thumbnailKey);
    }
    return { deletedId: deleted[0].id, fileKeys: keys };
  } catch (error) {
    wrapDbError('deleteProjectOwned', error);
  }
}

export async function getAdminOverview() {
  try {
    const [usersCount] = await db.select({ total: count() }).from(profiles);
    const [projectsCount] = await db.select({ total: count() }).from(projects);
    const [clipsCount] = await db.select({ total: count() }).from(clips);
    const [storageAgg] = await db
      .select({ totalBytes: sum(uploadedVideos.sizeBytes) })
      .from(uploadedVideos);
    const [creditsAgg] = await db
      .select({ totalUsed: sum(usageCredits.totalUsed) })
      .from(usageCredits);

    const jobStats = await db
      .select({
        status: processingJobs.status,
        total: count(),
      })
      .from(processingJobs)
      .groupBy(processingJobs.status);

    const planStats = await db
      .select({
        plan: subscriptions.plan,
        total: count(),
      })
      .from(subscriptions)
      .groupBy(subscriptions.plan);

    const failedJobs = await db
      .select({
        id: processingJobs.id,
        projectId: processingJobs.projectId,
        currentStep: processingJobs.currentStep,
        errorMessage: processingJobs.errorMessage,
        createdAt: processingJobs.createdAt,
        ownerEmail: profiles.email,
      })
      .from(processingJobs)
      .innerJoin(profiles, eq(processingJobs.profileId, profiles.id))
      .where(eq(processingJobs.status, 'failed'))
      .orderBy(desc(processingJobs.createdAt))
      .limit(20);

    const userList = await db
      .select({
        id: profiles.id,
        email: profiles.email,
        fullName: profiles.fullName,
        role: profiles.role,
        createdAt: profiles.createdAt,
        plan: subscriptions.plan,
        creditBalance: usageCredits.balance,
        creditsUsed: usageCredits.totalUsed,
      })
      .from(profiles)
      .leftJoin(subscriptions, eq(subscriptions.profileId, profiles.id))
      .leftJoin(usageCredits, eq(usageCredits.profileId, profiles.id))
      .orderBy(desc(profiles.createdAt))
      .limit(50);

    return {
      totals: {
        users: Number(usersCount?.total ?? 0),
        projects: Number(projectsCount?.total ?? 0),
        clips: Number(clipsCount?.total ?? 0),
        storageBytes: Number(storageAgg?.totalBytes ?? 0),
        creditsConsumed: Number(creditsAgg?.totalUsed ?? 0),
      },
      jobStats: jobStats.map((j) => ({ status: j.status, total: Number(j.total) })),
      planStats: planStats.map((p) => ({ plan: p.plan, total: Number(p.total) })),
      failedJobs,
      users: userList,
    };
  } catch (error) {
    wrapDbError('getAdminOverview', error);
  }
}

export async function adminAdjustUserCredits(targetProfileId: string, delta: number, reason: string) {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .update(usageCredits)
        .set({
          balance: sql`GREATEST(0, ${usageCredits.balance} + ${delta})`,
          totalGranted:
            delta > 0 ? sql`${usageCredits.totalGranted} + ${delta}` : usageCredits.totalGranted,
          updatedAt: new Date(),
        })
        .where(eq(usageCredits.profileId, targetProfileId))
        .returning();

      if (!row) return null;

      await tx.insert(creditTransactions).values({
        profileId: targetProfileId,
        amount: delta,
        reason,
      });

      return row;
    });
  } catch (error) {
    wrapDbError('adminAdjustUserCredits', error);
  }
}

export async function adminUpdateUserRole(targetProfileId: string, role: UserRole) {
  try {
    const [row] = await db
      .update(profiles)
      .set({ role, updatedAt: new Date() })
      .where(eq(profiles.id, targetProfileId))
      .returning();
    return row ?? null;
  } catch (error) {
    wrapDbError('adminUpdateUserRole', error);
  }
}

export async function updateProjectStatusOwned(
  projectId: string,
  profileId: string,
  status: ProjectStatus,
  errorMessage: string | null = null,
) {
  try {
    const [row] = await db
      .update(projects)
      .set({ status, errorMessage, updatedAt: new Date() })
      .where(and(eq(projects.id, projectId), eq(projects.profileId, profileId)))
      .returning();
    return row ?? null;
  } catch (error) {
    wrapDbError('updateProjectStatusOwned', error);
  }
}

