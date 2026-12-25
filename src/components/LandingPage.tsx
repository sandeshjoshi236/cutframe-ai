import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  Captions,
  ChevronDown,
  CloudUpload,
  Download,
  Film,
  Layers,
  Link2,
  Menu,
  Moon,
  Play,
  ScanFace,
  Scissors,
  Smartphone,
  Sparkles,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTheme } from '../context/ThemeContext.tsx';
import { PLAN_CATALOG, type PlanTier } from '../types/index.ts';

interface LandingPageProps {
  onOpenStudio: () => void;
  onStartUpload: () => void;
  onStartUrlImport: (prefillUrl?: string) => void;
  onOpenAuth: (mode?: 'signin' | 'signup') => void;
  isAuthenticated: boolean;
}

const PREVIEW_CLIPS = [
  {
    id: 'podcast',
    src: '/src/assets/images/clip_preview_podcast_1798125423469.jpg',
    title: 'Why distribution beats product polish',
    meta: '0:42 · 9:16 vertical · Score 88/100',
    captionPrefix: 'The biggest shift happens when',
    captionHighlight: 'you clip daily',
  },
  {
    id: 'keynote',
    src: '/src/assets/images/clip_preview_keynote_1798125423728.jpg',
    title: 'Three signals that predict audience retention',
    meta: '0:56 · 9:16 vertical · Score 84/100',
    captionPrefix: 'Watch the first three seconds of',
    captionHighlight: 'every story',
  },
  {
    id: 'creator',
    src: '/src/assets/images/clip_preview_creator_1798125423631.jpg',
    title: 'Designing hooks without clickbait',
    meta: '0:34 · 9:16 vertical · Score 81/100',
    captionPrefix: 'Start with the answer, then',
    captionHighlight: 'show the proof',
  },
];

const HOW_IT_WORKS = [
  {
    num: '01.',
    icon: CloudUpload,
    title: 'Upload or paste a video link',
    body: 'Drop MP4, MOV, WebM, MKV, or M4V files up to 500 MB—or paste an authorized direct video link. YouTube URLs preview title and thumbnail instantly.',
  },
  {
    num: '02.',
    icon: Sparkles,
    title: 'AI finds the best moments',
    body: 'FFmpeg extracts crisp audio, transcribes speech into timestamped lines, and AI ranks strong hooks, insights, and standalone stories automatically.',
  },
  {
    num: '03.',
    icon: Download,
    title: 'Export and publish your clips',
    body: 'Reframe into vertical 9:16, fine-tune animated caption styles, and render HD MP4 files ready for TikTok, YouTube Shorts, Reels, and Facebook.',
  },
];

const FAQS = [
  {
    q: 'Which video formats and links are supported?',
    a: 'You can upload MP4, MOV, WebM, MKV, and M4V files up to 500 MB using resumable chunked uploads. Direct authorized public video URLs can be imported straight into Studio, and YouTube URLs display official metadata previews without bypassing platform rules.',
  },
  {
    q: 'How are credits deducted during processing?',
    a: 'Processing uses 5 credits per started minute of source video and only charges once AI transcription and highlight analysis finish successfully. Failed validations never deduct credits.',
  },
  {
    q: 'Are Stripe credentials required to use Cutframe?',
    a: 'No. Online checkout and paid subscriptions are disabled until you configure a supported payment provider. You can sign up and run Cutframe on the Free plan with zero payment credentials.',
  },
  {
    q: 'Can I edit captions and reframe clips before exporting?',
    a: 'Yes. Every clip opens in the browser editor with frame-accurate trimming, 9:16 / 16:9 / 1:1 crop positioning, editable transcripts, 4 caption presets, burned-in MP4 rendering, and SRT subtitle exports.',
  },
];

const PLATFORMS = ['TikTok', 'YouTube Shorts', 'Instagram Reels', 'Facebook Reels'];

const HERO_HIGHLIGHTS = [
  { value: 'AI', label: 'Smart clipping' },
  { value: '9:16', label: 'Vertical video' },
  { value: 'HD', label: 'Export quality' },
];

export function LandingPage({
  onOpenStudio,
  onStartUpload,
  onStartUrlImport,
  onOpenAuth,
  isAuthenticated,
}: LandingPageProps) {
  const { theme, toggleTheme } = useTheme();
  const [heroTab, setHeroTab] = useState<'upload' | 'url'>('upload');
  const [heroUrl, setHeroUrl] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activePreviewId, setActivePreviewId] = useState(PREVIEW_CLIPS[0].id);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const planOrder: PlanTier[] = ['free', 'pro', 'business'];

  const activePreview = PREVIEW_CLIPS.find((c) => c.id === activePreviewId) ?? PREVIEW_CLIPS[0];

  const handleHeroSubmit = (e?: FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = heroUrl.trim();
    if (trimmed) {
      onStartUrlImport(trimmed);
      return;
    }
    if (heroTab === 'url') {
      onStartUrlImport();
    } else {
      onStartUpload();
    }
  };

  return (
    <div
      id="top"
      className="min-h-screen bg-[#FAFAFB] text-[#111113] dark:bg-[#08080A] dark:text-[#F4F4F5] transition-colors overflow-x-clip"
    >
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 border-b border-black/[0.06] dark:border-white/[0.07] bg-white/80 dark:bg-[#08080A]/78 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-6 px-5 sm:px-6 py-3.5">
          {/* Brand */}
          <a
            href="#top"
            className="inline-flex items-center gap-2 font-display text-xl font-bold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap shrink-0"
          >
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#F97316] to-[#F59E0B] text-white shadow-[0_6px_18px_-6px_rgba(249,115,22,0.75)]">
              <Scissors className="h-3.5 w-3.5" />
            </span>
            cutframe
          </a>

          {/* Desktop Navigation */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-zinc-600 dark:text-zinc-300">
            <a
              href="#features"
              className="hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Features
            </a>
            <a
              href="#how-it-works"
              className="hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              How it works
            </a>
            <a
              href="#pricing"
              className="hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Pricing
            </a>
            <a
              href="#faq"
              className="hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              FAQ
            </a>
          </nav>

          {/* Actions */}
          <div className="hidden md:flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => (isAuthenticated ? onOpenStudio() : onOpenAuth('signin'))}
              className="px-3 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap"
            >
              {isAuthenticated ? 'Studio' : 'Login'}
            </button>
            <button
              type="button"
              onClick={() => (isAuthenticated ? onOpenStudio() : onOpenAuth('signup'))}
              className="btn-orange-gradient rounded-xl px-4 py-2 text-sm font-semibold text-white whitespace-nowrap shrink-0"
            >
              Get Started
            </button>
          </div>

          {/* Mobile Menu Toggle */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label="Toggle navigation menu"
            className="md:hidden inline-flex items-center justify-center rounded-xl border border-zinc-200 dark:border-white/10 p-2 text-zinc-700 dark:text-zinc-200"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {/* Mobile Drawer */}
        <AnimatePresence initial={false}>
          {mobileMenuOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.18 }}
              className="md:hidden overflow-hidden border-t border-black/[0.06] dark:border-white/[0.07] bg-white/95 dark:bg-[#0D0D10]/95 backdrop-blur-xl"
            >
              <div className="flex flex-col gap-1 px-5 py-4">
                {[
                  { label: 'Features', href: '#features' },
                  { label: 'How it works', href: '#how-it-works' },
                  { label: 'Pricing', href: '#pricing' },
                  { label: 'FAQ', href: '#faq' },
                ].map((link) => (
                  <a
                    key={link.href}
                    href={link.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className="rounded-lg px-3 py-2.5 text-sm font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]"
                  >
                    {link.label}
                  </a>
                ))}
                <div className="mt-3 pt-3 border-t border-black/[0.06] dark:border-white/[0.08] flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      if (isAuthenticated) onOpenStudio();
                      else onOpenAuth('signin');
                    }}
                    className="w-full rounded-xl border border-zinc-300 dark:border-white/15 px-4 py-2.5 text-sm font-medium text-zinc-800 dark:text-zinc-100"
                  >
                    {isAuthenticated ? 'Open Studio' : 'Login'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      if (isAuthenticated) onOpenStudio();
                      else onOpenAuth('signup');
                    }}
                    className="btn-orange-gradient w-full rounded-xl px-4 py-2.5 text-sm font-semibold text-white"
                  >
                    Get Started
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      <main>
        {/* Cinematic Hero inspired by attached reference */}
        <section className="relative pt-14 pb-16 md:pt-20 md:pb-24">
          {/* Animated Ambient Orange & Amber Backdrop (pure radial gradient — zero blur pass) */}
          <div
            aria-hidden="true"
            className="hero-glow-orb pointer-events-none absolute inset-x-0 -top-28 mx-auto h-[540px] max-w-5xl bg-[radial-gradient(ellipse_at_50%_30%,rgba(249,115,22,0.28),rgba(245,158,11,0.12)_38%,transparent_72%)]"
          />

          <div className="relative mx-auto max-w-5xl px-5 sm:px-6 text-center">
            <motion.p
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider uppercase text-[#EA580C] dark:text-[#FB923C]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              AI Video Repurposing Studio
            </motion.p>

            <motion.h1
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.42, delay: 0.05, ease: [0.16, 1, 0.3, 1] }}
              className="mt-5 mx-auto max-w-4xl font-display text-[clamp(2.5rem,5.4vw,4.35rem)] font-bold leading-[1.06] tracking-tight text-zinc-950 dark:text-white [text-wrap:balance]"
            >
              One Video.{' '}
              <span className="text-orange-gradient">Endless Viral Moments.</span>
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.42, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
              className="mt-4 mx-auto max-w-xl text-base md:text-lg leading-relaxed text-zinc-600 dark:text-zinc-400"
            >
              Turn long videos into engaging short-form content with the power of AI.
            </motion.p>

            {/* Centerpiece Glassmorphism Upload & Video Link Console */}
            <motion.form
              onSubmit={handleHeroSubmit}
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="glass-panel mt-10 mx-auto max-w-2xl rounded-[20px] p-5 sm:p-7 text-left"
            >
              {/* Dual Mode Tabs */}
              <div
                role="tablist"
                aria-label="Choose video source"
                className="mb-5 grid grid-cols-2 gap-1 rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-zinc-100/90 dark:bg-white/[0.04] p-1"
              >
                {([
                  { id: 'upload', label: 'Upload Video', icon: Upload },
                  { id: 'url', label: 'Paste Video Link', icon: Link2 },
                ] as const).map((tab) => {
                  const Icon = tab.icon;
                  const active = heroTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setHeroTab(tab.id)}
                      className={`relative inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? 'text-zinc-950 dark:text-white'
                          : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="hero-input-tab"
                          transition={{ type: 'spring', stiffness: 440, damping: 34 }}
                          className="absolute inset-0 rounded-xl bg-white dark:bg-white/[0.1] shadow-sm border border-black/[0.04] dark:border-white/[0.08]"
                        />
                      )}
                      <Icon className="relative z-10 h-4 w-4 shrink-0 text-[#F97316]" />
                      <span className="relative z-10">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <AnimatePresence mode="wait" initial={false}>
                {heroTab === 'upload' ? (
                  <motion.div
                    key="upload-pane"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16 }}
                    className="space-y-5"
                  >
                    <button
                      type="button"
                      onClick={onStartUpload}
                      className="group w-full rounded-[16px] border border-dashed border-zinc-300 dark:border-white/[0.16] hover:border-[#F97316]/80 bg-zinc-50/70 dark:bg-white/[0.025] hover:bg-[#F97316]/[0.04] px-6 py-7 text-center transition-colors"
                    >
                      <CloudUpload className="mx-auto h-9 w-9 text-[#F97316] transition-transform duration-200 group-hover:-translate-y-0.5" />
                      <p className="mt-2.5 font-display text-lg font-semibold text-zinc-900 dark:text-white">
                        Drop your video here
                      </p>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        MP4, MOV, WebM, MKV or M4V · Up to 500 MB · Click to browse
                      </p>
                    </button>

                    <div className="flex items-center gap-3">
                      <div className="h-px flex-1 bg-zinc-200 dark:bg-white/[0.08]" />
                      <span className="text-[11px] font-medium tracking-wider uppercase text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                        Or paste a video link
                      </span>
                      <div className="h-px flex-1 bg-zinc-200 dark:bg-white/[0.08]" />
                    </div>

                    <input
                      type="url"
                      value={heroUrl}
                      onChange={(e) => setHeroUrl(e.target.value)}
                      placeholder="https://youtube.com/watch?v=... or direct MP4 URL"
                      className="w-full rounded-xl border border-zinc-300 dark:border-white/[0.12] bg-white dark:bg-[#19191E] px-4 py-3 text-sm text-zinc-900 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:border-[#F97316] focus:outline-none transition-colors"
                    />
                  </motion.div>
                ) : (
                  <motion.div
                    key="url-pane"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16 }}
                    className="space-y-3 py-2"
                  >
                    <label
                      htmlFor="hero-video-url"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Paste a public video URL
                    </label>
                    <div className="relative">
                      <Link2 className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#F97316]" />
                      <input
                        id="hero-video-url"
                        type="url"
                        value={heroUrl}
                        onChange={(e) => setHeroUrl(e.target.value)}
                        placeholder="https://youtube.com/watch?v=... or https://example.com/video.mp4"
                        className="w-full rounded-xl border border-zinc-300 dark:border-white/[0.12] bg-white dark:bg-[#19191E] pl-10 pr-4 py-3.5 text-sm text-zinc-900 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:border-[#F97316] focus:outline-none transition-colors"
                      />
                    </div>
                    <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                      Direct authorized MP4, MOV, WebM, MKV, and M4V links import straight into
                      Studio. YouTube links preview real title and thumbnail metadata without
                      bypassing platform restrictions.
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>

              <button
                type="submit"
                className="btn-orange-gradient mt-5 w-full inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3.5 text-sm sm:text-base font-semibold text-white whitespace-nowrap"
              >
                Generate viral clips
                <ArrowRight className="h-4 w-4" />
              </button>
            </motion.form>

            {/* 3-Column Highlight Strip matching screenshot */}
            <div className="mt-10 mx-auto max-w-2xl grid grid-cols-3 gap-4 sm:gap-8 text-center">
              {HERO_HIGHLIGHTS.map((item) => (
                <div key={item.value} className="py-2">
                  <p className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-zinc-950 dark:text-white tabular-nums">
                    {item.value}
                  </p>
                  <p className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                    {item.label}
                  </p>
                </div>
              ))}
            </div>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-zinc-500 dark:text-zinc-500">
              <span>Optimized for</span>
              {PLATFORMS.map((platform, idx) => (
                <span key={platform} className="inline-flex items-center gap-3">
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">{platform}</span>
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* Cinematic Product Preview Showcase */}
        <section className="relative py-16 md:py-24 border-t border-black/[0.06] dark:border-white/[0.06]">
          <div className="mx-auto max-w-6xl px-5 sm:px-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
              <div>
                <h2 className="font-display text-3xl md:text-4xl font-semibold tracking-tight text-zinc-950 dark:text-white [text-wrap:balance]">
                  Built like a modern editing suite
                </h2>
                <p className="mt-2.5 max-w-xl text-base text-zinc-600 dark:text-zinc-400">
                  Review automatically reframed 9:16 cuts, fine-tune captions, and export sharp MP4
                  clips directly from the browser.
                </p>
              </div>
              <p className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                9:16 · 16:9 · 1:1 · ASS captions
              </p>
            </div>

            {/* Interactive Glass Player Frame + Clip Switcher */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              <div className="lg:col-span-8 glass-panel relative rounded-[20px] overflow-hidden p-2.5">
                <div className="relative aspect-video w-full overflow-hidden rounded-[14px] bg-zinc-950">
                  <img
                    src="/src/assets/images/hero_editing_studio_1798125423521.jpg"
                    alt="Cutframe post-production editing workspace showing timeline and vertical clips"
                    width={1280}
                    height={714}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/15" />

                  {/* Subtle Floating Preview Overlay */}
                  <div className="float-subtle absolute top-4 right-4 hidden sm:flex items-center gap-2 rounded-xl border border-white/15 bg-black/55 backdrop-blur-md px-3.5 py-2 text-xs text-white">
                    <Smartphone className="h-3.5 w-3.5 text-[#FB923C]" />
                    <span>Auto-reframed 9:16 ready</span>
                  </div>

                  <div className="absolute bottom-0 inset-x-0 p-5 sm:p-7 flex flex-col sm:flex-row sm:items-end justify-between gap-4 text-white">
                    <div>
                      <p className="font-mono text-xs tabular-nums text-[#FB923C]">
                        FFmpeg H.264 / AAC · Synchronized word captions
                      </p>
                      <p className="mt-1 font-display text-lg sm:text-xl font-semibold">
                        From long recording to ready-to-post shorts in one studio.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => (isAuthenticated ? onOpenStudio() : onOpenAuth('signup'))}
                      className="btn-orange-gradient inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold text-white whitespace-nowrap shrink-0"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Open Studio
                    </button>
                  </div>
                </div>
              </div>

              {/* Active 9:16 Vertical Preview */}
              <div className="lg:col-span-4 glass-panel rounded-[20px] p-4 flex flex-col justify-between gap-4">
                <div className="relative aspect-[9/14] max-h-[360px] w-full overflow-hidden rounded-[14px] bg-zinc-950">
                  <AnimatePresence mode="wait">
                    <motion.img
                      key={activePreview.id}
                      src={activePreview.src}
                      alt={activePreview.title}
                      width={640}
                      height={1146}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      initial={{ opacity: 0.25, scale: 1.02 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0.25 }}
                      transition={{ duration: 0.2 }}
                      className="h-full w-full object-cover"
                    />
                  </AnimatePresence>
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
                  <div className="absolute inset-x-4 bottom-6 text-center">
                    <span className="inline-block rounded-lg bg-black/75 backdrop-blur-sm px-3 py-1.5 font-display text-sm font-semibold leading-snug text-white">
                      {activePreview.captionPrefix}{' '}
                      <span className="text-[#FB923C]">{activePreview.captionHighlight}</span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {PREVIEW_CLIPS.map((clip, i) => (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => setActivePreviewId(clip.id)}
                      className={`flex-1 rounded-lg px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                        clip.id === activePreview.id
                          ? 'bg-[#F97316] text-white'
                          : 'bg-zinc-100 dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-white/[0.1]'
                      }`}
                    >
                      Clip 0{i + 1}
                    </button>
                  ))}
                </div>
                <div className="text-left">
                  <p className="text-sm font-semibold text-zinc-900 dark:text-white truncate">
                    {activePreview.title}
                  </p>
                  <p className="mt-0.5 text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                    {activePreview.meta}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works — 3 Steps */}
        <section
          id="how-it-works"
          className="relative py-20 border-t border-black/[0.06] dark:border-white/[0.06] bg-zinc-50/70 dark:bg-[#0B0B0E]"
        >
          <div className="mx-auto max-w-6xl px-5 sm:px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#EA580C] dark:text-[#FB923C]">
                Workflow
              </p>
              <h2 className="mt-2 font-display text-3xl md:text-4xl font-semibold tracking-tight text-zinc-950 dark:text-white [text-wrap:balance]">
                Three steps from raw footage to published shorts
              </h2>
            </div>

            <div className="mt-12 grid grid-cols-1 md:grid-cols-3 gap-6">
              {HOW_IT_WORKS.map((step, idx) => {
                const Icon = step.icon;
                return (
                  <motion.div
                    key={step.num}
                    initial={{ opacity: 0, y: 14 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, amount: 0.1 }}
                    transition={{ duration: 0.26, delay: idx * 0.04 }}
                    className="glass-card rounded-[18px] p-7 transition-transform duration-200 hover:-translate-y-0.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#F97316]/12 text-[#F97316]">
                        <Icon className="h-5 w-5" />
                      </span>
                      <span className="font-mono text-xs font-medium tabular-nums text-zinc-400 dark:text-zinc-500">
                        {step.num}
                      </span>
                    </div>
                    <h3 className="mt-5 font-display text-xl font-semibold text-zinc-950 dark:text-white">
                      {step.title}
                    </h3>
                    <p className="mt-2.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                      {step.body}
                    </p>
                  </motion.div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Features Section — 6 Requested Capabilities */}
        <section
          id="features"
          className="relative py-20 border-t border-black/[0.06] dark:border-white/[0.06]"
        >
          <div className="mx-auto max-w-6xl px-5 sm:px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#EA580C] dark:text-[#FB923C]">
                Features
              </p>
              <h2 className="mt-2 font-display text-3xl md:text-4xl font-semibold tracking-tight text-zinc-950 dark:text-white [text-wrap:balance]">
                Everything needed to ship short-form consistently
              </h2>
            </div>

            <div className="mt-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[
                {
                  icon: Sparkles,
                  title: 'AI Highlight Detection',
                  body: 'Scores hooks, standalone context, clarity, and pacing across every segment with written rationale from 0 to 100.',
                },
                {
                  icon: Captions,
                  title: 'Smart Captions',
                  body: 'Synchronized subtitles with word highlighting, 4 editorial presets, color controls, ASS burn-in, and SRT export.',
                },
                {
                  icon: ScanFace,
                  title: 'Automatic Face Tracking',
                  body: 'Keep speakers centered cleanly with guided horizontal and vertical crop framing before rendering every shot.',
                },
                {
                  icon: Smartphone,
                  title: 'Vertical 9:16 Reframing',
                  body: 'Switch seamlessly between 9:16 vertical, 16:9 landscape, and 1:1 square formats from a single source upload.',
                },
                {
                  icon: Layers,
                  title: 'Multiple Clip Generation',
                  body: 'Produce multiple ranked clips per long video automatically, each with editable start and end timestamps.',
                },
                {
                  icon: Film,
                  title: 'HD MP4 Export',
                  body: 'Server-side FFmpeg renders crisp H.264/AAC MP4 files up to 4K (plan dependent), stored privately with batch ZIP downloads.',
                },
              ].map((feat, idx) => {
                const Icon = feat.icon;
                return (
                  <motion.div
                    key={feat.title}
                    initial={{ opacity: 0, y: 14 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, amount: 0.1 }}
                    transition={{ duration: 0.32, delay: idx * 0.04 }}
                    className="group glass-card rounded-[18px] p-7 transition-all duration-200 hover:-translate-y-0.5 hover:border-[#F97316]/40"
                  >
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#F97316]/18 to-[#F59E0B]/10 text-[#F97316] transition-transform duration-200 group-hover:scale-105">
                      <Icon className="h-5 w-5" />
                    </span>
                    <h3 className="mt-5 font-display text-lg font-semibold text-zinc-950 dark:text-white">
                      {feat.title}
                    </h3>
                    <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                      {feat.body}
                    </p>
                  </motion.div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Pricing */}
        <section
          id="pricing"
          className="relative py-20 border-t border-black/[0.06] dark:border-white/[0.06] bg-zinc-50/70 dark:bg-[#0B0B0E]"
        >
          <div className="mx-auto max-w-6xl px-5 sm:px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#EA580C] dark:text-[#FB923C]">
                Pricing
              </p>
              <h2 className="mt-2 font-display text-3xl md:text-4xl font-semibold tracking-tight text-zinc-950 dark:text-white">
                Simple credit-based plans
              </h2>
              <p className="mt-2.5 text-base text-zinc-600 dark:text-zinc-400">
                Processing uses 5 credits per started minute—billed only after AI analysis
                succeeds.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
              {planOrder.map((tier) => {
                const plan = PLAN_CATALOG[tier];
                const featured = tier === 'pro';
                return (
                  <div
                    key={tier}
                    className={`glass-card rounded-[20px] p-7 flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5 ${
                      featured
                        ? 'border-[#F97316]/60 dark:border-[#F97316]/55 shadow-[0_24px_60px_-28px_rgba(249,115,22,0.4)]'
                        : ''
                    }`}
                  >
                    <div>
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="font-display text-xl font-semibold text-zinc-950 dark:text-white">
                          {plan.name}
                        </h3>
                        {featured && (
                          <span className="text-xs font-semibold text-[#EA580C] dark:text-[#FB923C]">
                            Popular
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                        {plan.audience}
                      </p>
                      <p className="mt-5 font-display text-3xl font-bold tabular-nums text-zinc-950 dark:text-white">
                        {plan.priceLabel}
                      </p>

                      <dl className="mt-5 space-y-2.5 border-t border-black/[0.06] dark:border-white/[0.08] pt-5 text-sm">
                        <div className="flex justify-between">
                          <dt className="text-zinc-600 dark:text-zinc-400">Credits</dt>
                          <dd className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
                            {plan.monthlyCredits} / mo
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-zinc-600 dark:text-zinc-400">Clips per video</dt>
                          <dd className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
                            Up to {plan.maxClipsPerProject}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-zinc-600 dark:text-zinc-400">Max export</dt>
                          <dd className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
                            {plan.maxExportResolution.toUpperCase()}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="text-zinc-600 dark:text-zinc-400">Upload limit</dt>
                          <dd className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
                            {plan.maxUploadMb} MB
                          </dd>
                        </div>
                      </dl>

                      <ul className="mt-5 space-y-2 text-xs text-zinc-600 dark:text-zinc-400">
                        {plan.features.map((f) => (
                          <li key={f}>{f}</li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={tier !== 'free'}
                      onClick={() => {
                        if (tier !== 'free') return;
                        if (isAuthenticated) onOpenStudio();
                        else onOpenAuth('signup');
                      }}
                      className={`mt-7 w-full rounded-xl px-4 py-2.5 text-sm font-semibold whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed ${
                        tier === 'free'
                          ? 'btn-orange-gradient text-white'
                          : 'border border-zinc-300 dark:border-white/[0.14] text-zinc-600 dark:text-zinc-400'
                      }`}
                    >
                      {tier === 'free' ? 'Start Free' : 'Unavailable — checkout disabled'}
                    </button>
                  </div>
                );
              })}
            </div>

            <p className="mt-5 text-xs text-zinc-500 dark:text-zinc-400">
              Online checkout and paid subscriptions are disabled until a supported payment
              provider is configured. No payment credentials are required to use Cutframe on the
              Free plan.
            </p>
          </div>
        </section>

        {/* FAQ */}
        <section
          id="faq"
          className="py-20 border-t border-black/[0.06] dark:border-white/[0.06]"
        >
          <div className="mx-auto max-w-3xl px-5 sm:px-6">
            <h2 className="font-display text-3xl font-semibold tracking-tight text-zinc-950 dark:text-white">
              Frequently asked questions
            </h2>
            <div className="mt-8 divide-y divide-black/[0.08] dark:divide-white/[0.08] border-y border-black/[0.08] dark:border-white/[0.08]">
              {FAQS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q} className="py-5">
                    <button
                      type="button"
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                      className="flex w-full items-center justify-between gap-4 text-left"
                    >
                      <span className="font-display text-base font-medium text-zinc-900 dark:text-white">
                        {item.q}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-[#F97316] transition-transform duration-200 ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                    <AnimatePresence initial={false}>
                      {isOpen && (
                        <motion.p
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration: 0.18 }}
                          className="overflow-hidden pt-3 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400"
                        >
                          {item.a}
                        </motion.p>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-black/[0.06] dark:border-white/[0.06] py-10">
        <div className="mx-auto flex max-w-6xl flex-col sm:flex-row items-center justify-between gap-6 px-5 sm:px-6 text-sm text-zinc-600 dark:text-zinc-400">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-2 font-display font-bold text-zinc-950 dark:text-white">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-gradient-to-br from-[#F97316] to-[#F59E0B] text-white">
                <Scissors className="h-3 w-3" />
              </span>
              cutframe
            </span>
            <span className="text-xs text-zinc-500">AI Video Clipping Platform</span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-6 text-xs">
            <a href="#features" className="hover:text-zinc-950 dark:hover:text-white">
              Features
            </a>
            <a href="#how-it-works" className="hover:text-zinc-950 dark:hover:text-white">
              How it works
            </a>
            <a href="#pricing" className="hover:text-zinc-950 dark:hover:text-white">
              Pricing
            </a>
            <a href="#faq" className="hover:text-zinc-950 dark:hover:text-white">
              FAQ
            </a>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-white/15 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors whitespace-nowrap"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
