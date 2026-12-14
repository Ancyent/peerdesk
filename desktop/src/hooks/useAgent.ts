import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { AgentStatus } from '../types';
import { canHost } from '../lib/platform';
import { usePhoneServer } from '../phone/server';

const DEFAULT_STATUS: AgentStatus = {
  running: false,
  peer_id: '',
  approval_status: 'standalone',
  server_url: null,
  access_mode: 'full',
  password: null,
  password_set: null,
  own_password: null,
  both_passwords: false,
  managed_by_service: null,
};

function useHost() {
  const [status, setStatus] = useState<AgentStatus>(DEFAULT_STATUS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await invoke<AgentStatus>('get_agent_status');
      setStatus(s);
    } catch {
      /* not running yet */
    }
  }, []);

  const start = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const s = await invoke<AgentStatus>('start_agent');
      setStatus(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const stop = useCallback(async () => {
    setLoading(true);
    try {
      await invoke('stop_agent');
      setStatus((prev) => ({ ...prev, running: false }));
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    timer.current = setInterval(refresh, 5000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [refresh]);

  return { status, loading, error, refresh, start, stop };
}

const nothing = async () => {};

/** A phone controls other machines and is never one: there is nothing to start
 *  or to ask about, only the server it was told. */
function usePhone(): ReturnType<typeof useHost> {
  const server = usePhoneServer();
  return {
    status: useMemo(() => ({ ...DEFAULT_STATUS, server_url: server }), [server]),
    loading: false, error: '', refresh: nothing, start: nothing, stop: nothing,
  };
}

export const useAgent = canHost ? useHost : usePhone;
