import { useCallback, useEffect, useRef, useState } from 'react';
import { preferStereoOpus } from '../audio/sdp';
import type { QualitySettings } from './quality';
import { av1TooSlow, withoutAv1, type VideoFormat } from './videoFormat';
import { watchLink, type LinkEvent } from './watchLink';

export type PeerMessage =
  | { type: 'offer'; sdp: string }
  | { type: 'ice_candidate'; candidate: RTCIceCandidateInit };

export interface PeerLinkOptions {
  send: (msg: PeerMessage) => void;
  /** Relay and STUN servers. May reject: the last known ones are used then. */
  iceServers: () => Promise<RTCIceServer[]>;
  onLink: (e: LinkEvent) => void;
  /** How the picture may arrive. Left out: whatever suits both sides. */
  videoFormat?: () => VideoFormat;
  /** Every message on the clipboard channel, as received (see @pd/clipboard). */
  onClipboard?: (raw: unknown) => void;
  /** What the host says about the session itself (`control` channel). It gets
   *  here even when the link to the server is gone. Not for older hosts. */
  onHost?: (raw: unknown) => void;
}

const PUBLIC_STUN: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
/** The connection must not wait for the server list longer than this. */
const ICE_SERVERS_TIMEOUT_MS = 5_000;

interface Link {
  pc: RTCPeerConnection;
  stopWatching: () => void;
  input: RTCDataChannel;
  clipboard: RTCDataChannel;
  files: RTCDataChannel;
  control: RTCDataChannel;
  terminal: RTCDataChannel;
}

/** The direct connection to the machine: its picture, sound and channels.
 *
 *  `startOffer` may be called again to replace a connection that died. The last
 *  picture stays until the new one arrives, so a session that is coming back
 *  does not go black. */
export function usePeerLink(options: PeerLinkOptions) {
  const opts = useRef(options);
  opts.current = options;
  const linkRef = useRef<Link | null>(null);
  // Bumped by every start and stop: a start still waiting for the server list
  // must not bring up a connection nobody wants any more.
  const generation = useRef(0);
  const lastServers = useRef<RTCIceServer[]>(PUBLIC_STUN);
  const [stream, setStream] = useState<MediaStream | null>(null);
  // The host's audio, on its own stream so it plays through its own element
  // (with its own mute control) while the video element stays muted.
  const [audioStream, setAudioStream] = useState<MediaStream | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);

  /** Drops the connection but leaves its last picture on screen. */
  const close = useCallback(() => {
    generation.current++;
    const link = linkRef.current;
    linkRef.current = null;
    link?.stopWatching();
    link?.pc.close();
    setCursor(null);
  }, []);

  const startOffer = useCallback(async () => {
    close();
    const mine = generation.current;

    const h264Only = opts.current.videoFormat?.() === 'h264';
    const noAv1 = h264Only ? Promise.resolve(true) : av1TooSlow();

    // Without a relay, machines on different networks connect but show nothing.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const servers = await Promise.race([
        opts.current.iceServers(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), ICE_SERVERS_TIMEOUT_MS);
        }),
      ]);
      if (servers.length) lastServers.current = servers;
    } catch (e) {
      console.warn('Relay servers unavailable, using the last known ones', e);
    } finally {
      clearTimeout(timer);
    }
    if (mine !== generation.current) return;

    const pc = new RTCPeerConnection({ iceServers: lastServers.current });
    const channel = (label: string, init: RTCDataChannelInit = { ordered: true }) => pc.createDataChannel(label, init);
    const cursorCh = channel('cursor', { ordered: false, maxRetransmits: 0 });
    const input = channel('input');
    const link: Link = {
      pc,
      stopWatching: watchLink(pc, e => opts.current.onLink(e), input),
      input,
      clipboard: channel('clipboard'),
      files: channel('filetransfer'),
      control: channel('control'),
      terminal: channel('terminal'),
    };
    linkRef.current = link;

    link.clipboard.onmessage = e => opts.current.onClipboard?.(e.data);
    link.control.onmessage = e => opts.current.onHost?.(e.data);
    cursorCh.onmessage = (e) => {
      try {
        const p = JSON.parse(e.data as string);
        if (typeof p.x === 'number') setCursor({ x: p.x, y: p.y });
      } catch { /* ignore */ }
    };
    pc.ontrack = (e) => {
      if (e.track.kind === 'audio') setAudioStream(e.streams[0] ?? new MediaStream([e.track]));
      else if (e.streams[0]) setStream(e.streams[0]);
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) opts.current.send({ type: 'ice_candidate', candidate: e.candidate.toJSON() });
    };

    // Audio is always offered: the host decides (and announces) whether it
    // sends any. Hosts older than audio support simply answer without it.
    // As transceivers, not the legacy offerToReceive* options: the Mac's
    // WebKit ignores those, and its offer then asked for no picture at all.
    try {
      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.addTransceiver('audio', { direction: 'recvonly' });
      const offer = await pc.createOffer();
      try {
        await pc.setLocalDescription({ type: offer.type, sdp: preferStereoOpus(offer.sdp ?? '') });
      } catch {
        // A browser that refuses the edited SDP gets the original: mono audio
        // beats no session.
        await pc.setLocalDescription(offer);
      }
      const sdp = pc.localDescription?.sdp ?? offer.sdp;
      const drop = await noAv1;
      if (sdp && mine === generation.current) opts.current.send({ type: 'offer', sdp: drop ? withoutAv1(sdp) : sdp });
    } catch (e) {
      // Closed while it was being prepared: nobody is waiting for it.
      if (mine === generation.current) throw e;
    }
  }, [close]);

  const disconnect = useCallback(() => {
    close();
    setStream(null);
    setAudioStream(null);
  }, [close]);

  useEffect(() => close, [close]);

  const handleAnswer = useCallback(async (sdp: string) => {
    await linkRef.current?.pc.setRemoteDescription({ type: 'answer', sdp });
  }, []);

  const handleIceCandidate = useCallback(async (candidate: RTCIceCandidateInit) => {
    await linkRef.current?.pc.addIceCandidate(candidate);
  }, []);

  const sendInput = useCallback((event: object) => {
    const ch = linkRef.current?.input;
    if (ch?.readyState === 'open') ch.send(JSON.stringify(event));
  }, []);

  // Already-encoded clipboard messages (chunks of one text). False when the
  // channel is not open, so the caller can tell the text did not leave.
  const sendClipboard = useCallback((messages: string[]): boolean => {
    const ch = linkRef.current?.clipboard;
    if (ch?.readyState !== 'open') return false;
    for (const m of messages) ch.send(m);
    return true;
  }, []);

  const tellHost = useCallback((what: object) => {
    const ch = linkRef.current?.control;
    const msg = JSON.stringify(what);
    if (ch?.readyState === 'open') ch.send(msg);
    else ch?.addEventListener('open', () => ch.send(msg), { once: true });
  }, []);
  const setQuality = useCallback((q: QualitySettings) => tellHost({ type: 'set_quality', ...q }), [tellHost]);
  const setOwnPointer = useCallback((on: boolean) => tellHost({ type: 'own_pointer', on }), [tellHost]);

  const getPc = useCallback(() => linkRef.current?.pc ?? null, []);
  const getFtChannel = useCallback(() => linkRef.current?.files ?? null, []);
  const getTerminalChannel = useCallback(() => linkRef.current?.terminal ?? null, []);

  return {
    startOffer, close, disconnect, handleAnswer, handleIceCandidate, stream, audioStream, cursor,
    sendInput, sendClipboard, setQuality, setOwnPointer, getPc, getFtChannel, getTerminalChannel,
  };
}
