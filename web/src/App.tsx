import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from './auth/useAuth';
import { MachinesProvider } from './machines/MachinesContext';
import { InvitePage } from './pages/InvitePage';
import { JoinPage } from './pages/JoinPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { parsePath, type RoutablePage } from './routing/paths';
import { useRoute } from './routing/useRoute';
import { useThemeRuntime } from './theme/useThemeRuntime';
import { Workspace } from './Workspace';

/** Where the address bar points. */
export interface Place {
  page: RoutablePage;
  sub: string | null;
  params: Record<string, string>;
  /** Another number each time something is opened, so that picking the same
   *  list again starts it afresh. */
  visit: number;
}

export default function App() {
  const { t } = useTranslation('common');
  const { user, loading, activeAccountId } = useAuth();
  const [place, setPlace] = useState<Place>(() => ({ ...parsePath(window.location.pathname, window.location.search), visit: 0 }));
  const arrive = (page: RoutablePage, sub: string | null, params: Record<string, string>) =>
    setPlace(p => ({ page, sub, params, visit: p.visit + 1 }));
  const navigate = useRoute((page, sub, params) => {
    // Back to a login address while signed in: there is nothing to do there.
    if (user && (page === 'login' || page === 'register')) {
      window.history.replaceState({}, '', '/machines');
      arrive('machines', null, {});
    } else {
      arrive(page, sub, params);
    }
  });
  const go = useCallback((page: RoutablePage, sub: string | null = null, params: Record<string, string> = {}) => {
    navigate(page, sub, params);
    arrive(page, sub, params);
  }, [navigate]);

  // The account's theme on every page; its in-session stylesheet only while
  // the viewer is open (from connecting to disconnect).
  const inViewer = place.page === 'viewer' && place.sub !== null;
  useThemeRuntime(user ? activeAccountId : null, inViewer);

  const atDoor = place.page === 'login' || place.page === 'register';
  // After login, don't linger on /login or /register.
  useEffect(() => {
    if (user && atDoor) go('machines');
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-3)' }}>{t('common:loading')}</div>
  );

  // A setup link is for the computer it is opened on, signed in or not.
  if (place.page === 'join') return <JoinPage token={place.sub ?? ''} />;

  if (!user) {
    if (place.page === 'invite' && place.sub) return <InvitePage token={place.sub} />;
    if (place.page === 'register') return <RegisterPage onGoLogin={() => go('login')} />;
    return <LoginPage onGoRegister={() => go('register')} />;
  }

  // A signed-in user can also open an invite link (e.g. to join a second
  // account) -- InvitePage itself branches on whether useAuth() has a user.
  if (place.page === 'invite') return <InvitePage token={place.sub ?? ''} />;

  return (
    // Keyed: nothing of one person or account is left for the next, neither
    // the list nor an open session.
    <MachinesProvider key={`${user.id}:${activeAccountId}`} userId={user.id} accountId={activeAccountId} paused={inViewer}>
      <Workspace place={atDoor ? { ...place, page: 'machines', sub: null, params: {} } : place} go={go} />
    </MachinesProvider>
  );
}
