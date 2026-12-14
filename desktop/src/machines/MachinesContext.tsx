import { createContext, useContext, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useAgentContext } from '../context/AppContext';
import { useMachines } from './useMachines';

/** Given directly only in a session window; see src/sessions. */
export const MachinesContext = createContext<ReturnType<typeof useMachines> | null>(null);

/** One list for the whole app: the home screen shows it, and a session looks up
 *  its machine's name and saved password in it. */
export function MachinesProvider({ children }: { children: ReactNode }) {
  const { status } = useAgentContext();
  const { user, ensureFreshToken } = useAuth();
  const value = useMachines({ serverUrl: status.server_url, userId: user?.id ?? null, getToken: ensureFreshToken });
  return <MachinesContext.Provider value={value}>{children}</MachinesContext.Provider>;
}

export function useMachineList() {
  const v = useContext(MachinesContext);
  if (!v) throw new Error('useMachineList used outside MachinesProvider');
  return v;
}
