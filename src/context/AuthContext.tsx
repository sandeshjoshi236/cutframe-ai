import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { auth, authFetch, logOut } from '../lib/firebase.ts';
import type {
  CreditBalance,
  CreditTransaction,
  SubscriptionInfo,
  UserProfile,
} from '../types/index.ts';

interface AccountCapabilities {
  stripeConfigured: boolean;
  checkoutEnabled: boolean;
  paidSubscriptionsEnabled: boolean;
  supabaseStorageConfigured: boolean;
  missingSupabaseVars: string[];
  geminiConfigured: boolean;
  firebaseAdminPrivilegedConfigured?: boolean;
  youtubeApiConfigured?: boolean;
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  subscription: SubscriptionInfo | null;
  credits: CreditBalance | null;
  transactions: CreditTransaction[];
  stats: { totalProjects: number; totalClips: number };
  capabilities: AccountCapabilities;
  loading: boolean;
  accountError: string | null;
  refreshAccount: () => Promise<void>;
  signOutUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionInfo | null>(null);
  const [credits, setCredits] = useState<CreditBalance | null>(null);
  const [transactions, setTransactions] = useState<CreditTransaction[]>([]);
  const [stats, setStats] = useState({ totalProjects: 0, totalClips: 0 });
  const [capabilities, setCapabilities] = useState<AccountCapabilities>({
    stripeConfigured: false,
    checkoutEnabled: false,
    paidSubscriptionsEnabled: false,
    supabaseStorageConfigured: true,
    missingSupabaseVars: [],
    geminiConfigured: true,
    firebaseAdminPrivilegedConfigured: false,
    youtubeApiConfigured: false,
  });
  const [loading, setLoading] = useState(true);
  const [accountError, setAccountError] = useState<string | null>(null);

  const refreshAccount = useCallback(async () => {
    if (!auth.currentUser) {
      setProfile(null);
      setSubscription(null);
      setCredits(null);
      setTransactions([]);
      setStats({ totalProjects: 0, totalClips: 0 });
      setAccountError(null);
      return;
    }

    try {
      const res = await authFetch('/api/me');
      if (!res.ok) {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || `Could not load account profile (HTTP ${res.status}).`);
        }
        throw new Error(
          res.status === 404
            ? 'Backend endpoint /api/me was not found (HTTP 404). Make sure the Cutframe API is deployed.'
            : `Could not load account profile (HTTP ${res.status}).`,
        );
      }
      const data = await res.json();
      setProfile(data.profile ?? null);
      setSubscription(data.subscription ?? null);
      setCredits(data.credits ?? null);
      setTransactions(Array.isArray(data.transactions) ? data.transactions : []);
      setStats(data.stats ?? { totalProjects: 0, totalClips: 0 });
      if (data.capabilities) setCapabilities(data.capabilities);
      setAccountError(null);
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Account sync failed.');
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        await refreshAccount();
      } else {
        setProfile(null);
        setSubscription(null);
        setCredits(null);
        setTransactions([]);
        setStats({ totalProjects: 0, totalClips: 0 });
      }
      setLoading(false);
    });
    return () => unsubscribe();
  }, [refreshAccount]);

  const signOutUser = useCallback(async () => {
    await logOut();
    setProfile(null);
    setSubscription(null);
    setCredits(null);
    setTransactions([]);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        subscription,
        credits,
        transactions,
        stats,
        capabilities,
        loading,
        accountError,
        refreshAccount,
        signOutUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
