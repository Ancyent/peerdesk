import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { T } from './t';

/** A shell on the host, over the session's terminal channel. */
export function TerminalView({ channel }: { channel: RTCDataChannel | null }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !channel) return;
    const term = new Terminal({
      fontFamily: 'monospace', fontSize: 13, cursorBlink: true,
      theme: { background: '#0d1117' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();

    channel.binaryType = 'arraybuffer';
    const onMsg = (e: MessageEvent) => {
      if (typeof e.data === 'string') term.write(e.data);
      else term.write(new Uint8Array(e.data));
    };
    channel.addEventListener('message', onMsg);

    const sendResize = () => {
      try { channel.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows })); } catch { /* not open yet */ }
    };
    const dataDisp = term.onData(d => { try { channel.send(d); } catch { /* not open */ } });
    const resizeDisp = term.onResize(() => sendResize());
    const onWinResize = () => fit.fit();
    window.addEventListener('resize', onWinResize);
    if (channel.readyState === 'open') sendResize();
    else channel.addEventListener('open', sendResize, { once: true });
    term.focus();

    return () => {
      channel.removeEventListener('message', onMsg);
      window.removeEventListener('resize', onWinResize);
      dataDisp.dispose();
      resizeDisp.dispose();
      term.dispose();
    };
  }, [channel]);

  // The padding sits on a wrapper: the fit addon sizes the terminal from its
  // direct parent, so padding there would be counted as usable width.
  return (
    <div data-testid="terminal-view" style={{ width: '100%', height: '100%', boxSizing: 'border-box', padding: '0 10px', background: '#0d1117' }}>
      <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}

/** What a session with a host that has no screen shows: its shell, or why
 *  there is none. With the terminal denied the agent refuses the channel, so
 *  an empty terminal would sit there forever with no explanation. */
export function TerminalStage({ t, channel, allowed }: { t: T; channel: RTCDataChannel | null; allowed: boolean }) {
  if (allowed) return <TerminalView channel={channel} />;
  return (
    <div style={{
      height: '100%', display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', gap: 10,
      padding: 24, textAlign: 'center', background: 'var(--bg-base)',
    }}>
      <div style={{ fontSize: 15, color: 'var(--text-1)' }}>{t('viewer:terminal.disabledTitle')}</div>
      <div style={{ fontSize: 13, color: 'var(--text-2)', maxWidth: 420 }}>{t('viewer:terminal.disabledBody')}</div>
    </div>
  );
}
