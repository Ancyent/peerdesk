import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { formatPeerId } from '@pd/viewer';
import type { AgentStatus, AppSettings } from '../types';
import { canControl, type Visitor } from './visitor';

/** `TrayItem` in src-tauri/src/windows.rs. Without a label it is a line
 *  between groups. `show` and `quit` never come back here: Rust does those. */
export interface TrayItem { id: string; label?: string; disabled?: boolean; checked?: boolean; /** Used on a Mac only. */ shortcut?: string }

type T = (key: string, options?: Record<string, unknown>) => string;

export interface TrayState {
  status: AgentStatus;
  settings: Pick<AppSettings, 'access_mode'>;
  visitor: Visitor | null;
  /** Machines to reach with one click, most recent first. */
  recent: Array<{ peerId: string; name: string }>;
}

/** `{name}` stays as it is: Rust fills in the compiled product name, so a
 *  branded build names itself. */
export function trayItems({ status, settings, visitor, recent }: TrayState, t: T): TrayItem[] {
  const hosting = status.running && !status.managed_by_service;
  const groups: TrayItem[][] = [
    visitor ? [
      { id: 'visitor', disabled: true, label: t('app:tray.connected', { name: visitor.name ?? visitor.remote_ip }) },
      ...(visitor.control
        ? [{ id: canControl(visitor) ? 'take' : 'give', label: t(canControl(visitor) ? 'home:visitor.takeControl' : 'home:visitor.giveControl') }]
        : []),
      { id: 'end', label: t('home:visitor.disconnect') },
    ] : [],
    status.peer_id && (hosting || status.managed_by_service) ? [
      { id: 'id', disabled: true, label: t('app:tray.id', { id: formatPeerId(status.peer_id) }) },
      { id: 'copy', label: t(status.password && hosting ? 'home:thisDevice.copyBoth' : 'home:thisDevice.copyId') },
      ...(hosting ? [{ id: 'access', label: t('app:tray.access'), checked: settings.access_mode !== 'no_incoming' }] : []),
    ] : [],
    recent.map(m => ({ id: `open:${m.peerId}`, label: t('home:list.connectTo', { name: m.name }) })),
    [
      { id: 'show', label: t('app:tray.show', { name: '{name}' }), shortcut: 'Cmd+O' },
      { id: 'settings', label: t('app:tabbar.settings'), shortcut: 'Cmd+,' },
      { id: 'quit', label: t('app:tray.quit'), shortcut: 'Cmd+Q' },
    ],
  ];
  return groups.filter(g => g.length > 0).flatMap((g, i) => (i === 0 ? g : [{ id: `line-${i}` }, ...g]));
}

/** Keeps the tray menu and its tooltip saying what is true now, and passes on
 *  what is picked from it. Failures are silent: a phone has no tray, and the
 *  menu Rust built at start still opens the window. */
export function useTrayMenu(items: TrayItem[], tooltip: string, onPick: (id: string) => void) {
  const wanted = JSON.stringify(items);
  useEffect(() => {
    invoke('set_tray_menu', { items: JSON.parse(wanted), tooltip }).catch(() => {});
  }, [wanted, tooltip]);

  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    listen<string>('tray-action', e => pick.current(e.payload))
      .then((unlisten) => { if (gone) unlisten(); else stop = unlisten; })
      .catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);
}
