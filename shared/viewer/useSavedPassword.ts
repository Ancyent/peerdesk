import { useCallback, useEffect, useRef, useState } from 'react';

interface Options {
  /** Whose passwords these are; null when signed out. */
  userId: string | null;
  /** The machine in the account, or null when the account does not have it. */
  machine: { id: string; has_saved_password?: boolean } | null;
  fetchPassword: (machineId: string) => Promise<string | null>;
  save: (machineId: string, password: string) => Promise<void>;
  forget: (machineId: string) => Promise<void>;
  onSaveFailed: () => void;
}

/** The password of one session: the one in the account, or the one typed.
 *
 *  A typed password is saved only once the host accepted it, and a saved one
 *  that was refused is forgotten, so the account never keeps a wrong one. */
export function useSavedPassword(options: Options) {
  const o = useRef(options);
  o.current = options;
  // Memory only: reconnecting needs it, and it goes when the tab does.
  const password = useRef('');
  const toSave = useRef<string | null>(null);
  const [source, setSource] = useState<'saved' | 'typed' | null>(null);
  const sourceRef = useRef(source);
  const [fetching, setFetching] = useState(false);
  const [refused, setRefused] = useState(false);
  const fetchId = useRef(0);

  const from = (s: 'saved' | 'typed' | null) => { sourceRef.current = s; setSource(s); };
  const cancel = useCallback(() => { fetchId.current++; setFetching(false); }, []);
  // Closed, signed out, or someone else signed in. The saved password, and the
  // one on its way, belong to the account that left; a typed one stays with
  // the person at the keyboard, but goes into no account they did not choose.
  useEffect(() => () => {
    cancel();
    toSave.current = null;
    setRefused(false);
    if (sourceRef.current !== 'saved') return;
    password.current = '';
    from(null);
  }, [options.userId, cancel]);

  return {
    /** The one to prove to the server. */
    current: useCallback(() => password.current, []),
    /** There is one. */
    ready: useCallback(() => sourceRef.current !== null, []),
    usingSaved: source === 'saved',
    fetching, refused, cancel,

    /** Gets the saved password, then calls `then`. Does neither when there is
     *  none, or when it was cancelled meanwhile. */
    useSaved: useCallback(async (then: () => void) => {
      const { userId, machine, fetchPassword } = o.current;
      if (!userId || !machine?.has_saved_password) return;
      const mine = ++fetchId.current;
      setFetching(true);
      const saved = await fetchPassword(machine.id).catch(() => null);
      if (mine !== fetchId.current) return;
      setFetching(false);
      if (saved === null) return;
      password.current = saved;
      toSave.current = null;
      from('saved');
      then();
    }, []),

    useTyped: useCallback((typed: string, remember: boolean) => {
      cancel();
      password.current = typed;
      toSave.current = remember ? o.current.machine?.id ?? null : null;
      setRefused(false);
      from('typed');
    }, [cancel]),

    accepted: useCallback(() => {
      const id = toSave.current;
      toSave.current = null;
      if (id) o.current.save(id, password.current).catch(() => o.current.onSaveFailed());
    }, []),

    failed: useCallback((wrongPassword: boolean) => {
      if (!wrongPassword) return;
      const { machine, forget } = o.current;
      toSave.current = null;
      if (sourceRef.current !== 'saved') return;
      setRefused(true);
      // Best effort: left there, it is refused and dropped again next time.
      if (machine) forget(machine.id).catch(() => {});
    }, []),
  };
}
