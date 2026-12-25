import { Loader2 } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LandingPage } from './components/LandingPage.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';

const Dashboard = lazy(() =>
  import('./components/Dashboard.tsx').then((m) => ({ default: m.Dashboard })),
);
const AuthModal = lazy(() =>
  import('./components/AuthModal.tsx').then((m) => ({ default: m.AuthModal })),
);

function StudioFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FAFAFB] dark:bg-[#08080A] text-zinc-400 text-sm gap-2">
      <Loader2 className="h-4 w-4 animate-spin text-[#F97316]" />
      Loading Studio...
    </div>
  );
}

function AppContent() {
  const { firebaseUser, loading } = useAuth();
  const [view, setView] = useState<'landing' | 'studio'>('landing');
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [openUploadAfterAuth, setOpenUploadAfterAuth] = useState(false);
  const [initialUploadTab, setInitialUploadTab] = useState<'upload' | 'url'>('upload');
  const [initialImportUrl, setInitialImportUrl] = useState('');

  // Never block LandingPage behind Firebase auth network resolution — paint frame 1 instantly.
  const waitingForStudioAuth = view === 'studio' && loading;
  const showStudio = view === 'studio' && Boolean(firebaseUser);

  const launchUploadFlow = (tab: 'upload' | 'url', url = '') => {
    setInitialUploadTab(tab);
    setInitialImportUrl(url);
    setOpenUploadAfterAuth(true);
    if (firebaseUser) {
      setView('studio');
    } else {
      setAuthMode('signup');
      setAuthModalOpen(true);
    }
  };

  return (
    <>
      {waitingForStudioAuth ? (
        <StudioFallback />
      ) : showStudio ? (
        <Suspense fallback={<StudioFallback />}>
          <Dashboard
            onGoHome={() => {
              setOpenUploadAfterAuth(false);
              setInitialImportUrl('');
              setView('landing');
            }}
            openUploadInitially={openUploadAfterAuth}
            initialUploadTab={initialUploadTab}
            initialImportUrl={initialImportUrl}
          />
        </Suspense>
      ) : (
        <LandingPage
          isAuthenticated={Boolean(firebaseUser)}
          onOpenStudio={() => {
            setOpenUploadAfterAuth(false);
            setInitialImportUrl('');
            setView('studio');
          }}
          onStartUpload={() => launchUploadFlow('upload')}
          onStartUrlImport={(prefillUrl) => launchUploadFlow('url', prefillUrl ?? '')}
          onOpenAuth={(mode = 'signin') => {
            setAuthMode(mode);
            setAuthModalOpen(true);
          }}
        />
      )}

      {authModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            open={authModalOpen}
            initialMode={authMode}
            onClose={() => setAuthModalOpen(false)}
            onAuthenticated={() => {
              setView('studio');
            }}
          />
        </Suspense>
      )}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
