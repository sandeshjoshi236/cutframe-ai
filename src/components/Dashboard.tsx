import {
  CreditCard,
  Download,
  Film,
  FolderOpen,
  LayoutDashboard,
  Link2,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Scissors,
  Settings,
  Shield,
  Sparkles,
  Sun,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { authFetch } from '../lib/firebase.ts';
import {
  formatBytes,
  formatDate,
  formatDuration,
  formatStatusLabel,
  getStatusTextColor,
} from '../lib/utils.ts';
import {
  PLAN_CATALOG,
  type ClipItem,
  type PlanTier,
  type ProjectDetail as ProjectDetailType,
  type ProjectItem,
} from '../types/index.ts';
import { UploadModal, type UploadModalTab } from './UploadModal.tsx';

const AdminDashboard = lazy(() =>
  import('./AdminDashboard.tsx').then((m) => ({ default: m.AdminDashboard })),
);
const ClipEditor = lazy(() =>
  import('./ClipEditor.tsx').then((m) => ({ default: m.ClipEditor })),
);
const ProjectDetail = lazy(() =>
  import('./ProjectDetail.tsx').then((m) => ({ default: m.ProjectDetail })),
);

type StudioSection =
  | 'overview'
  | 'projects'
  | 'videos'
  | 'clips'
  | 'billing'
  | 'settings'
  | 'admin';

interface DashboardProps {
  onGoHome: () => void;
  openUploadInitially?: boolean;
  initialUploadTab?: UploadModalTab;
  initialImportUrl?: string;
}

interface AggregatedClip {
  clip: ClipItem;
  project: ProjectDetailType;
}

export function Dashboard({
  onGoHome,
  openUploadInitially = false,
  initialUploadTab = 'upload',
  initialImportUrl = '',
}: DashboardProps) {
  const {
    profile,
    subscription,
    credits,
    transactions,
    stats,
    capabilities,
    refreshAccount,
    signOutUser,
  } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [section, setSection] = useState<StudioSection>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(openUploadInitially);
  const [uploadTab, setUploadTab] = useState<UploadModalTab>(initialUploadTab);
  const [uploadUrl, setUploadUrl] = useState<string>(initialImportUrl);

  const openVideoModal = (tab: UploadModalTab, prefillUrl = '') => {
    setUploadTab(tab);
    setUploadUrl(prefillUrl);
    setUploadOpen(true);
    setSidebarOpen(false);
  };

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'processing' | 'failed'>(
    'all',
  );

  const [galleryClips, setGalleryClips] = useState<AggregatedClip[]>([]);
  const [clipsLoading, setClipsLoading] = useState(false);
  const [clipsLoaded, setClipsLoaded] = useState(false);

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [autoProcessProjectId, setAutoProcessProjectId] = useState<string | null>(null);
  const [editingClipState, setEditingClipState] = useState<{
    clip: ClipItem;
    project: ProjectDetailType;
  } | null>(null);

  const [displayNameInput, setDisplayNameInput] = useState(profile?.fullName ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);

  useEffect(() => {
    setDisplayNameInput(profile?.fullName ?? '');
  }, [profile?.fullName]);

  const loadProjects = useCallback(async () => {
    try {
      const res = await authFetch('/api/projects');
      const data = (await res.json().catch(() => ({}))) as {
        projects?: ProjectItem[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Could not load projects.');
      setProjects(data.projects ?? []);
      setProjectsError(null);
      setClipsLoaded(false);
    } catch (err) {
      setProjectsError(err instanceof Error ? err.message : 'Failed to load projects.');
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const loadGeneratedClips = useCallback(async () => {
    const completed = projects.filter((p) => p.status === 'completed' || (p.clipCount ?? 0) > 0);
    if (completed.length === 0) {
      setGalleryClips([]);
      setClipsLoaded(true);
      return;
    }
    setClipsLoading(true);
    try {
      const subset = completed.slice(0, 12);
      const details = await Promise.all(
        subset.map(async (proj) => {
          try {
            const res = await authFetch(`/api/projects/${proj.id}`);
            if (!res.ok) return null;
            return (await res.json()) as ProjectDetailType;
          } catch {
            return null;
          }
        }),
      );
      const aggregated: AggregatedClip[] = [];
      for (const detail of details) {
        if (!detail || !Array.isArray(detail.clips)) continue;
        for (const clip of detail.clips) {
          aggregated.push({ clip, project: detail });
        }
      }
      setGalleryClips(aggregated);
      setClipsLoaded(true);
    } finally {
      setClipsLoading(false);
    }
  }, [projects]);

  useEffect(() => {
    if ((section === 'clips' || section === 'overview') && !projectsLoading && !clipsLoaded) {
      void loadGeneratedClips();
    }
  }, [section, projectsLoading, clipsLoaded, loadGeneratedClips]);

  const filteredProjects = projects.filter((p) => {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'completed') return p.status === 'completed';
    if (statusFilter === 'processing')
      return p.status === 'queued' || p.status === 'processing' || p.status === 'uploading';
    if (statusFilter === 'failed') return p.status === 'failed';
    return true;
  });

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileNotice(null);
    try {
      const res = await authFetch('/api/me', {
        method: 'PUT',
        body: JSON.stringify({ fullName: displayNameInput.trim() }),
      });
      if (!res.ok) throw new Error('Could not update display name.');
      await refreshAccount();
      setProfileNotice('Profile updated.');
    } catch (err) {
      setProfileNotice(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setSavingProfile(false);
    }
  };

  const activePlan = subscription?.plan ?? 'free';
  const maxUploadMb = PLAN_CATALOG[activePlan]?.maxUploadMb ?? 250;
  const maxResolution = subscription?.maxExportResolution ?? '720p';
  const canCheckout =
    capabilities.stripeConfigured &&
    capabilities.checkoutEnabled &&
    capabilities.paidSubscriptionsEnabled;

  const navItems: Array<{ id: StudioSection; label: string; icon: typeof FolderOpen }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'projects', label: 'My Projects', icon: FolderOpen },
    { id: 'videos', label: 'Recent Videos', icon: Video },
    { id: 'clips', label: 'Generated Clips', icon: Sparkles },
    { id: 'billing', label: 'Subscription', icon: CreditCard },
    { id: 'settings', label: 'Settings', icon: Settings },
    ...(profile?.role === 'admin'
      ? [{ id: 'admin' as const, label: 'Admin Console', icon: Shield }]
      : []),
  ];

  const handleNav = (id: StudioSection) => {
    setSection(id);
    setSelectedProjectId(null);
    setEditingClipState(null);
    setSidebarOpen(false);
  };

  const sectionLabel =
    editingClipState
      ? 'Clip Editor'
      : selectedProjectId
        ? 'Project Detail'
        : navItems.find((i) => i.id === section)?.label ?? section;

  const renderProjectCard = (project: ProjectItem) => (
    <button
      key={project.id}
      type="button"
      onClick={() => setSelectedProjectId(project.id)}
      className="group glass-card text-left rounded-[18px] overflow-hidden hover:border-[#F97316]/45 transition-all duration-200 hover:-translate-y-0.5 flex flex-col"
    >
      <div className="relative aspect-video w-full bg-zinc-100 dark:bg-zinc-950 overflow-hidden">
        {project.thumbnailUrl ? (
          <img
            src={project.thumbnailUrl}
            alt={project.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-zinc-900 via-zinc-950 to-[#1f130a]">
            <Film className="h-7 w-7 text-[#F97316]/50" />
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/70 to-transparent pointer-events-none" />
        <div className="absolute bottom-2.5 right-3 font-mono text-[11px] tabular-nums text-white/90">
          {formatDuration(project.sourceDurationSec || project.video?.durationSec || 0)}
        </div>
      </div>

      <div className="p-4 flex-1 flex flex-col justify-between gap-2">
        <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-white line-clamp-1">
          {project.title}
        </h3>
        <div className="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span className={`font-medium ${getStatusTextColor(project.status)}`}>
            {formatStatusLabel(project.status)}
          </span>
          <span className="font-mono tabular-nums whitespace-nowrap">
            {project.clipCount ?? 0} {(project.clipCount ?? 0) === 1 ? 'clip' : 'clips'}
          </span>
        </div>
        <p className="text-[11px] text-zinc-500">{formatDate(project.createdAt)}</p>
      </div>
    </button>
  );

  const renderClipCard = ({ clip, project }: AggregatedClip) => (
    <div
      key={clip.id}
      className="glass-card rounded-[18px] overflow-hidden flex flex-col justify-between hover:border-[#F97316]/45 transition-all duration-200 hover:-translate-y-0.5"
    >
      <div>
        <div className="relative aspect-[9/12] max-h-60 w-full bg-zinc-950 overflow-hidden">
          {clip.thumbnailUrl ? (
            <img
              src={clip.thumbnailUrl}
              alt={clip.title}
              loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-zinc-900 to-[#1f130a]">
              <Sparkles className="h-6 w-6 text-[#F97316]/50" />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
          <div className="absolute bottom-2.5 inset-x-3 flex items-center justify-between text-[11px] font-mono tabular-nums text-white/95">
            <span>{formatDuration(clip.durationSec)}</span>
            <span>{clip.aspectRatio}</span>
          </div>
        </div>

        <div className="p-4 space-y-1.5">
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-white line-clamp-2">
            {clip.title}
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
            {project.title} · Score <span className="font-mono tabular-nums">{clip.viralScore}/100</span>
          </p>
        </div>
      </div>

      <div className="px-4 pb-4 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setEditingClipState({ clip, project })}
          className="flex-1 rounded-xl bg-zinc-900 dark:bg-white/[0.08] hover:bg-zinc-800 dark:hover:bg-white/[0.14] px-3 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap"
        >
          Edit clip
        </button>
        {(clip.exportUrl || clip.streamUrl) && (
          <a
            href={clip.exportUrl || clip.streamUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Download ${clip.title}`}
            className="inline-flex items-center justify-center rounded-xl border border-zinc-300 dark:border-white/[0.14] p-2 text-zinc-700 dark:text-zinc-200 hover:border-[#F97316]/60 hover:text-[#F97316] transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    </div>
  );

  const storageAlert = !capabilities.supabaseStorageConfigured && (
    <div className="rounded-2xl border border-amber-400/40 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
      Supabase Storage needs configuration before uploading or importing videos. Set{' '}
      <span className="font-mono">
        {(capabilities.missingSupabaseVars.length
          ? capabilities.missingSupabaseVars
          : [
              'SUPABASE_URL',
              'SUPABASE_PUBLISHABLE_KEY',
              'SUPABASE_SECRET_KEY',
              'SUPABASE_BUCKET',
            ]
        ).join(', ')}
      </span>{' '}
      in Settings &gt; Secrets (private bucket <span className="font-mono">videos</span>).
    </div>
  );

  const skeletonGrid = (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
      {[1, 2, 3].map((idx) => (
        <div key={idx} className="glass-card rounded-[18px] overflow-hidden animate-pulse">
          <div className="aspect-video w-full bg-zinc-200 dark:bg-white/[0.06]" />
          <div className="p-4 space-y-2.5">
            <div className="h-4 w-3/4 rounded bg-zinc-200 dark:bg-white/[0.08]" />
            <div className="h-3 w-1/2 rounded bg-zinc-200 dark:bg-white/[0.05]" />
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#FAFAFB] text-[#111113] dark:bg-[#08080A] dark:text-[#F4F4F5] transition-colors">
      {/* Subtle Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[360px] bg-[radial-gradient(ellipse_at_top_center,rgba(249,115,22,0.08),transparent_62%)] dark:bg-[radial-gradient(ellipse_at_top_center,rgba(249,115,22,0.11),transparent_60%)]"
      />

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Glass Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 border-r border-black/[0.07] dark:border-white/[0.07] bg-white/95 dark:bg-[#0C0C10]/95 backdrop-blur-xl flex flex-col justify-between transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="flex items-center justify-between px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.07]">
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex items-center gap-2 font-display text-lg font-bold tracking-tight text-zinc-950 dark:text-white"
            >
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-gradient-to-br from-[#F97316] to-[#F59E0B] text-white">
                <Scissors className="h-3 w-3" />
              </span>
              cutframe
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close navigation"
              className="lg:hidden rounded-lg p-1.5 text-zinc-500"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-4 space-y-2">
            <button
              type="button"
              onClick={() => openVideoModal('upload')}
              className="btn-orange-gradient w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white whitespace-nowrap"
            >
              <Upload className="h-4 w-4" />
              Upload Video
            </button>
            <button
              type="button"
              onClick={() => openVideoModal('url')}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-200 dark:border-white/[0.12] bg-zinc-50 dark:bg-white/[0.03] hover:border-[#F97316]/50 px-4 py-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200 transition-colors whitespace-nowrap"
            >
              <Link2 className="h-3.5 w-3.5 text-[#F97316]" />
              Paste Video Link
            </button>
          </div>

          <nav className="px-3 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id && !selectedProjectId && !editingClipState;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNav(item.id)}
                  className={`w-full flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#F97316]/12 text-[#EA580C] dark:text-[#FB923C]'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-white/[0.05] hover:text-zinc-950 dark:hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Credits Summary & Account Footer */}
        <div className="border-t border-black/[0.06] dark:border-white/[0.07] p-4 space-y-4">
          <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.03] p-3">
            <div className="flex items-center justify-between text-xs text-zinc-500">
              <span>Available credits</span>
              <span className="capitalize">{activePlan}</span>
            </div>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-950 dark:text-white">
              {credits?.balance ?? 0}
            </p>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                {profile?.fullName || profile?.email || 'Creator'}
              </p>
              <p className="truncate text-[11px] text-zinc-500">{profile?.email}</p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={toggleTheme}
                aria-label="Toggle theme"
                className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/[0.07]"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={signOutUser}
                aria-label="Sign out"
                className="rounded-lg p-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/[0.07] hover:text-rose-500"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Workspace Viewport */}
      <div className="relative flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-4 border-b border-black/[0.06] dark:border-white/[0.07] bg-white/80 dark:bg-[#08080A]/80 backdrop-blur-xl px-5 py-3.5 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden rounded-lg p-1.5 text-zinc-600 dark:text-zinc-300"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="text-xs font-medium text-zinc-500 truncate">
              Studio / <span className="text-zinc-900 dark:text-white">{sectionLabel}</span>
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openVideoModal('url')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 dark:border-white/[0.14] bg-white dark:bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100 hover:border-[#F97316]/60 whitespace-nowrap shrink-0"
            >
              <Link2 className="h-3.5 w-3.5 text-[#F97316]" />
              <span className="hidden sm:inline">Paste Video Link</span>
              <span className="sm:hidden">Link</span>
            </button>
            <button
              type="button"
              onClick={() => openVideoModal('upload')}
              className="btn-orange-gradient inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Upload Video</span>
              <span className="sm:hidden">Upload</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          <Suspense
            fallback={
              <div className="flex items-center justify-center gap-2 py-20 text-sm text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin text-[#F97316]" />
                Loading workspace...
              </div>
            }
          >
          {editingClipState ? (
            <ClipEditor
              clip={editingClipState.clip}
              project={editingClipState.project}
              maxResolution={maxResolution}
              onBack={() => setEditingClipState(null)}
              onClipUpdated={(updated) => {
                setEditingClipState((prev) =>
                  prev
                    ? {
                        clip: updated,
                        project: {
                          ...prev.project,
                          clips: prev.project.clips.map((c) =>
                            c.id === updated.id ? updated : c,
                          ),
                        },
                      }
                    : null,
                );
                setClipsLoaded(false);
              }}
            />
          ) : selectedProjectId ? (
            <ProjectDetail
              projectId={selectedProjectId}
              autoStartProcessing={autoProcessProjectId === selectedProjectId}
              onBack={() => {
                setSelectedProjectId(null);
                setAutoProcessProjectId(null);
                loadProjects();
              }}
              onEditClip={(clip, project) => setEditingClipState({ clip, project })}
              onDeleted={() => {
                setSelectedProjectId(null);
                setAutoProcessProjectId(null);
                loadProjects();
                refreshAccount();
              }}
              onAccountChanged={refreshAccount}
            />
          ) : section === 'overview' ? (
            <div className="space-y-8">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                    Welcome back{profile?.fullName ? `, ${profile.fullName.split(' ')[0]}` : ''}
                  </h1>
                  <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                    Upload a video or paste a link to generate captioned vertical clips.
                  </p>
                </div>
              </div>

              {storageAlert}

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: 'Videos processed', value: stats.totalProjects },
                  { label: 'Clips created', value: stats.totalClips },
                  { label: 'Available credits', value: credits?.balance ?? 0 },
                  { label: 'Credits used', value: credits?.totalUsed ?? 0 },
                ].map((kpi) => (
                  <div key={kpi.label} className="glass-card rounded-[16px] p-5">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{kpi.label}</p>
                    <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-white">
                      {kpi.value}
                    </p>
                  </div>
                ))}
              </div>

              {/* Dual Quick Launch Strip */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => openVideoModal('upload')}
                  className="glass-panel group rounded-[18px] p-6 text-left hover:border-[#F97316]/50 transition-all duration-200 flex items-center gap-4"
                >
                  <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#F97316]/14 text-[#F97316] group-hover:scale-105 transition-transform">
                    <Upload className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                      Upload Video
                    </h2>
                    <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                      MP4, MOV, WebM, MKV or M4V · Up to {maxUploadMb} MB
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => openVideoModal('url')}
                  className="glass-panel group rounded-[18px] p-6 text-left hover:border-[#F97316]/50 transition-all duration-200 flex items-center gap-4"
                >
                  <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-amber-500/14 text-amber-500 group-hover:scale-105 transition-transform">
                    <Link2 className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-base font-semibold text-zinc-950 dark:text-white">
                      Paste Video Link
                    </h2>
                    <p className="mt-0.5 text-xs text-zinc-600 dark:text-zinc-400">
                      Direct authorized video URLs or YouTube metadata preview
                    </p>
                  </div>
                </button>
              </div>

              {/* Recent Projects Preview */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-semibold text-zinc-950 dark:text-white">
                    Recent projects
                  </h2>
                  {projects.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSection('projects')}
                      className="text-xs font-medium text-[#EA580C] dark:text-[#FB923C] hover:underline"
                    >
                      View all
                    </button>
                  )}
                </div>

                {projectsLoading ? (
                  skeletonGrid
                ) : projects.length === 0 ? (
                  <div className="glass-card rounded-[18px] p-10 text-center">
                    <Film className="mx-auto h-7 w-7 text-[#F97316]/70" />
                    <h3 className="mt-3 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                      Add your first video
                    </h3>
                    <p className="mx-auto mt-1 max-w-md text-sm text-zinc-600 dark:text-zinc-400">
                      Upload a local recording or paste an authorized video link to start generating
                      shorts.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                    {projects.slice(0, 3).map(renderProjectCard)}
                  </div>
                )}
              </div>

              {/* Latest Clips Preview */}
              {galleryClips.length > 0 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-lg font-semibold text-zinc-950 dark:text-white">
                      Latest generated clips
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection('clips')}
                      className="text-xs font-medium text-[#EA580C] dark:text-[#FB923C] hover:underline"
                    >
                      View gallery
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                    {galleryClips.slice(0, 4).map(renderClipCard)}
                  </div>
                </div>
              )}
            </div>
          ) : section === 'projects' ? (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                    My Projects
                  </h1>
                  <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                    Manage uploaded videos, processing status, and generated clip sets.
                  </p>
                </div>

                <div className="inline-flex items-center gap-1 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-zinc-100 dark:bg-white/[0.04] p-1 self-start">
                  {(['all', 'completed', 'processing', 'failed'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setStatusFilter(f)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                        statusFilter === f
                          ? 'bg-white dark:bg-white/[0.12] text-zinc-950 dark:text-white shadow-sm'
                          : 'text-zinc-600 dark:text-zinc-400'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              {storageAlert}

              {projectsError && (
                <p className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
                  {projectsError}
                </p>
              )}

              {projectsLoading ? (
                skeletonGrid
              ) : filteredProjects.length === 0 ? (
                <div className="glass-card rounded-[18px] p-12 text-center">
                  <Film className="mx-auto h-7 w-7 text-zinc-400" />
                  <h3 className="mt-3 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                    {projects.length === 0
                      ? 'No projects yet'
                      : 'No projects match this filter'}
                  </h3>
                  <p className="mx-auto mt-1 max-w-md text-sm text-zinc-600 dark:text-zinc-400">
                    {projects.length === 0
                      ? 'Upload a video or paste an authorized video URL to create your first project.'
                      : 'Switch filter tabs to view other project statuses.'}
                  </p>
                  {projects.length === 0 && (
                    <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => openVideoModal('upload')}
                        className="btn-orange-gradient inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold text-white whitespace-nowrap"
                      >
                        <Upload className="h-4 w-4" />
                        Upload Video
                      </button>
                      <button
                        type="button"
                        onClick={() => openVideoModal('url')}
                        className="inline-flex items-center gap-2 rounded-xl border border-zinc-300 dark:border-white/[0.15] px-5 py-2.5 text-sm font-medium text-zinc-900 dark:text-white whitespace-nowrap"
                      >
                        <Link2 className="h-4 w-4 text-[#F97316]" />
                        Paste Video Link
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                  {filteredProjects.map(renderProjectCard)}
                </div>
              )}
            </div>
          ) : section === 'videos' ? (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                  Recent Videos
                </h1>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  All uploaded and imported source videos stored in your private bucket.
                </p>
              </div>

              {projectsLoading ? (
                skeletonGrid
              ) : projects.length === 0 ? (
                <div className="glass-card rounded-[18px] p-12 text-center">
                  <Video className="mx-auto h-7 w-7 text-zinc-400" />
                  <h3 className="mt-3 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                    No videos uploaded yet
                  </h3>
                  <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                    Videos you upload or import appear here with duration, format, and status.
                  </p>
                </div>
              ) : (
                <div className="glass-card rounded-[18px] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-black/[0.06] dark:border-white/[0.08] text-zinc-500">
                        <tr>
                          <th className="px-5 py-3.5 font-medium">Video</th>
                          <th className="px-5 py-3.5 font-medium">Duration</th>
                          <th className="px-5 py-3.5 font-medium">Resolution</th>
                          <th className="px-5 py-3.5 font-medium">Size</th>
                          <th className="px-5 py-3.5 font-medium">Status</th>
                          <th className="px-5 py-3.5 font-medium text-right">Added</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                        {projects.map((p) => (
                          <tr
                            key={p.id}
                            onClick={() => setSelectedProjectId(p.id)}
                            className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-white/[0.03] transition-colors"
                          >
                            <td className="px-5 py-3.5 font-medium text-zinc-900 dark:text-white max-w-xs truncate">
                              {p.video?.originalFilename || p.title}
                            </td>
                            <td className="px-5 py-3.5 font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                              {formatDuration(p.sourceDurationSec || p.video?.durationSec || 0)}
                            </td>
                            <td className="px-5 py-3.5 font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                              {p.video?.width && p.video?.height
                                ? `${p.video.width}×${p.video.height}`
                                : '—'}
                            </td>
                            <td className="px-5 py-3.5 font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                              {p.video?.sizeBytes ? formatBytes(p.video.sizeBytes) : '—'}
                            </td>
                            <td className={`px-5 py-3.5 font-medium ${getStatusTextColor(p.status)}`}>
                              {formatStatusLabel(p.status)}
                            </td>
                            <td className="px-5 py-3.5 text-right text-zinc-500 whitespace-nowrap">
                              {formatDate(p.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : section === 'clips' ? (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                  Generated Clips
                </h1>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  Preview, fine-tune captions, and download rendered MP4 clips across projects.
                </p>
              </div>

              {clipsLoading ? (
                <div className="flex items-center gap-2 py-16 justify-center text-sm text-zinc-500">
                  <Loader2 className="h-4 w-4 animate-spin text-[#F97316]" />
                  Loading generated clips...
                </div>
              ) : galleryClips.length === 0 ? (
                <div className="glass-card rounded-[18px] p-12 text-center">
                  <Sparkles className="mx-auto h-7 w-7 text-[#F97316]/60" />
                  <h3 className="mt-3 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                    No generated clips yet
                  </h3>
                  <p className="mx-auto mt-1 max-w-md text-sm text-zinc-600 dark:text-zinc-400">
                    Process a video project and Cutframe will collect every short-form clip here.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                  {galleryClips.map(renderClipCard)}
                </div>
              )}
            </div>
          ) : section === 'billing' ? (
            <div className="space-y-8">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                  Subscription & Credits
                </h1>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  Processing uses 5 credits per started minute of video, charged only after AI
                  analysis succeeds.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {(['free', 'pro', 'business'] as PlanTier[]).map((tier) => {
                  const plan = PLAN_CATALOG[tier];
                  const isCurrent = activePlan === tier;
                  return (
                    <div
                      key={tier}
                      className={`glass-card rounded-[20px] p-6 flex flex-col justify-between ${
                        isCurrent ? 'border-[#F97316]/70' : ''
                      }`}
                    >
                      <div>
                        <div className="flex items-baseline justify-between gap-2">
                          <h2 className="font-display text-xl font-semibold text-zinc-950 dark:text-white">
                            {plan.name}
                          </h2>
                          {isCurrent && (
                            <span className="text-xs font-semibold text-[#EA580C] dark:text-[#FB923C]">
                              Current plan
                            </span>
                          )}
                        </div>
                        <p className="mt-2 font-display text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
                          {plan.priceLabel}
                        </p>
                        <ul className="mt-4 space-y-2 text-xs text-zinc-600 dark:text-zinc-400">
                          {plan.features.map((f) => (
                            <li key={f}>{f}</li>
                          ))}
                        </ul>
                      </div>
                      <button
                        type="button"
                        disabled={isCurrent || tier === 'free' || !canCheckout}
                        className="mt-6 w-full rounded-xl border border-zinc-300 dark:border-white/[0.15] px-4 py-2.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200 disabled:opacity-55 disabled:cursor-not-allowed whitespace-nowrap"
                      >
                        {isCurrent
                          ? 'Active'
                          : tier === 'free'
                            ? 'Included free tier'
                            : canCheckout
                              ? `Upgrade to ${plan.name}`
                              : 'Checkout disabled'}
                      </button>
                    </div>
                  );
                })}
              </div>

              {!canCheckout && (
                <p className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.03] px-4 py-3 text-xs text-zinc-600 dark:text-zinc-400">
                  Online checkout and paid subscriptions are disabled until a supported payment
                  provider is configured. Cutframe runs normally on the Free plan with no payment
                  credentials required.
                </p>
              )}

              {/* Credit Ledger */}
              <div className="glass-card rounded-[18px] overflow-hidden">
                <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.08]">
                  <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                    Credit history
                  </h2>
                </div>
                {transactions.length === 0 ? (
                  <p className="p-5 text-xs text-zinc-500">No credit transactions recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-black/[0.06] dark:border-white/[0.08] text-zinc-500">
                        <tr>
                          <th className="px-5 py-3 font-medium">Description</th>
                          <th className="px-5 py-3 font-medium text-right">Credits</th>
                          <th className="px-5 py-3 font-medium text-right">Date</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                        {transactions.map((tx) => (
                          <tr key={tx.id}>
                            <td className="px-5 py-3 text-zinc-800 dark:text-zinc-200">
                              {tx.reason}
                            </td>
                            <td
                              className={`px-5 py-3 text-right font-mono tabular-nums font-medium ${
                                tx.amount >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-zinc-700 dark:text-zinc-300'
                              }`}
                            >
                              {tx.amount >= 0 ? `+${tx.amount}` : tx.amount}
                            </td>
                            <td className="px-5 py-3 text-right text-zinc-500 whitespace-nowrap">
                              {formatDate(tx.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : section === 'settings' ? (
            <div className="max-w-xl space-y-6">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                  Settings
                </h1>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  Manage your display profile and workspace appearance.
                </p>
              </div>

              <form onSubmit={handleSaveProfile} className="glass-card rounded-[18px] p-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    Display name
                  </label>
                  <input
                    type="text"
                    required
                    value={displayNameInput}
                    onChange={(e) => setDisplayNameInput(e.target.value)}
                    className="w-full rounded-xl border border-zinc-300 dark:border-white/[0.12] bg-white dark:bg-[#19191E] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                    Email
                  </label>
                  <input
                    type="email"
                    disabled
                    value={profile?.email ?? ''}
                    className="w-full rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-white/[0.03] px-3.5 py-2.5 text-sm text-zinc-500"
                  />
                </div>
                <div className="flex items-center justify-between pt-2">
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="btn-orange-gradient rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {savingProfile ? 'Saving...' : 'Save profile'}
                  </button>
                  {profileNotice && <span className="text-xs text-zinc-500">{profileNotice}</span>}
                </div>
              </form>

              <div className="glass-card rounded-[18px] p-6 flex items-center justify-between">
                <div>
                  <h2 className="font-display text-sm font-semibold text-zinc-950 dark:text-white">
                    Appearance
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Switch between obsidian dark and light studio themes.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-300 dark:border-white/[0.14] px-3.5 py-2 text-xs font-medium"
                >
                  {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                  {theme === 'dark' ? 'Switch to light' : 'Switch to dark'}
                </button>
              </div>
            </div>
          ) : (
            <AdminDashboard />
          )}
          </Suspense>
        </main>
      </div>

      <UploadModal
        open={uploadOpen}
        initialTab={uploadTab}
        initialUrl={uploadUrl}
        maxUploadMb={maxUploadMb}
        storageConfigured={capabilities.supabaseStorageConfigured}
        missingStorageVars={capabilities.missingSupabaseVars}
        onClose={() => {
          setUploadOpen(false);
          setUploadUrl('');
        }}
        onUploaded={(projectId, autoProcess) => {
          setSection('projects');
          setEditingClipState(null);
          setAutoProcessProjectId(autoProcess ? projectId : null);
          setSelectedProjectId(projectId);
          loadProjects();
        }}
      />
    </div>
  );
}
