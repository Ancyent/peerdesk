// web/src/hooks/useWebRTC.ts
import { useCallback, useRef, useState } from 'react';
import type { SignalingMessage } from '../types/messages';
import { preferStereoOpus } from '@pd/audio';
import { api } from '../api/client';
import { getTokens } from '@pd/auth';

export function useWebRTC(
  sendSignaling: (msg: SignalingMessage) => void,
  /** Every message on the clipboard channel, as received (see @pd/clipboard). */
  onClipboardFromAgent?: (raw: unknown) => void
) {
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const inputChRef = useRef<RTCDataChannel | null>(null);
  const clipboardChRef = useRef<RTCDataChannel | null>(null);
  const ftChRef = useRef<RTCDataChannel | null>(null);
  const controlChRef = useRef<RTCDataChannel | null>(null);
  const cursorChRef = useRef<RTCDataChannel | null>(null);
  const terminalChRef = useRef<RTCDataChannel | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  // The host's audio, on its own stream so it plays through its own element
  // (with its own mute control) while the video element stays muted.
  const [audioStream, setAudioStream] = useState<MediaStream | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const sendSignalingRef = useRef(sendSignaling);
  sendSignalingRef.current = sendSignaling;
  const onClipboardRef = useRef(onClipboardFromAgent);
  onClipboardRef.current = onClipboardFromAgent;

  const startOffer = useCallback(async () => {
    // Close any existing connection before creating a new one
    pcRef.current?.close();
    inputChRef.current = null;
    clipboardChRef.current = null;
    ftChRef.current = null;
    controlChRef.current = null;
    cursorChRef.current = null;
    terminalChRef.current = null;
    setStream(null);
    setAudioStream(null);
    setCursor(null);

    // Fetch TURN/STUN config from the server so media can traverse NAT and
    // different subnets. Without a relay, peers on different networks complete
    // signaling/DTLS but no media flows → black screen. Fall back to public
    // STUN if the request fails (e.g. not logged in).
    let iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
    try {
      const token = getTokens()?.access;
      if (token) {
        const t = await api.turn.credentials(token);
        const stun = t.urls.filter((u) => u.startsWith('stun:'));
        const turn = t.urls.filter((u) => u.startsWith('turn:'));
        iceServers = [];
        if (stun.length) iceServers.push({ urls: stun });
        if (turn.length) iceServers.push({ urls: turn, username: t.username, credential: t.credential });
      }
    } catch (e) {
      console.warn('TURN credentials unavailable, using public STUN only', e);
    }

    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;

    inputChRef.current = pc.createDataChannel('input', { ordered: true });

    const clipboardCh = pc.createDataChannel('clipboard', { ordered: true });
    clipboardChRef.current = clipboardCh;
    clipboardCh.onmessage = (e) => {
      onClipboardRef.current?.(e.data);
    };

    const ftCh = pc.createDataChannel('filetransfer', { ordered: true });
    ftChRef.current = ftCh;

    const controlCh = pc.createDataChannel('control', { ordered: true });
    controlChRef.current = controlCh;

    const cursorCh = pc.createDataChannel('cursor', { ordered: false, maxRetransmits: 0 });
    cursorChRef.current = cursorCh;
    cursorCh.onmessage = (e) => {
      try { const p = JSON.parse(e.data as string); if (typeof p.x === 'number') setCursor({ x: p.x, y: p.y }); }
      catch { /* ignore */ }
    };

    const terminalCh = pc.createDataChannel('terminal', { ordered: true });
    terminalChRef.current = terminalCh;

    pc.ontrack = (e) => {
      if (e.track.kind === 'audio') {
        setAudioStream(e.streams[0] ?? new MediaStream([e.track]));
      } else if (e.streams[0]) {
        setStream(e.streams[0]);
      }
    };

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        sendSignalingRef.current({
          type: 'ice_candidate',
          candidate: e.candidate.toJSON(),
        });
      }
    };

    // Audio is always offered: the host decides (and announces) whether it
    // sends any. Hosts older than audio support simply answer without it.
    pc.createOffer({ offerToReceiveVideo: true, offerToReceiveAudio: true }).then(async (offer) => {
      const stereo = { type: offer.type, sdp: preferStereoOpus(offer.sdp ?? '') };
      try {
        await pc.setLocalDescription(stereo);
      } catch {
        // A browser that refuses the edited SDP gets the original: mono
        // audio beats no session.
        await pc.setLocalDescription(offer);
      }
      const sdp = pc.localDescription?.sdp ?? offer.sdp;
      if (sdp) {
        sendSignalingRef.current({ type: 'offer', sdp });
      }
    });
  }, []);

  const handleAnswer = useCallback(async (sdp: string) => {
    await pcRef.current?.setRemoteDescription({ type: 'answer', sdp });
  }, []);

  const handleIceCandidate = useCallback(async (candidate: RTCIceCandidateInit) => {
    await pcRef.current?.addIceCandidate(candidate);
  }, []);

  const sendInput = useCallback((event: object) => {
    const ch = inputChRef.current;
    if (ch?.readyState === 'open') {
      ch.send(JSON.stringify(event));
    }
  }, []);

  // Already-encoded clipboard messages (chunks of one text). False when the
  // channel is not open, so the caller can tell the text did not leave.
  const sendClipboard = useCallback((messages: string[]): boolean => {
    const ch = clipboardChRef.current;
    if (ch?.readyState !== 'open') return false;
    for (const m of messages) ch.send(m);
    return true;
  }, []);

  const setQuality = useCallback((q: { bitrate_kbps: number; fps: number; max_height: number }) => {
    const ch = controlChRef.current;
    const msg = JSON.stringify({ type: 'set_quality', ...q });
    if (ch?.readyState === 'open') ch.send(msg);
    else if (ch) ch.addEventListener('open', () => ch.send(msg), { once: true });
  }, []);

  const disconnect = useCallback(() => {
    pcRef.current?.close();
    pcRef.current = null;
    inputChRef.current = null;
    clipboardChRef.current = null;
    ftChRef.current = null;
    controlChRef.current = null;
    cursorChRef.current = null;
    terminalChRef.current = null;
    setStream(null);
    setAudioStream(null);
    setCursor(null);
  }, []);

  const getFtChannel = useCallback(() => ftChRef.current, []);
  const getPc = useCallback(() => pcRef.current, []);

  return { startOffer, stream, audioStream, cursor, handleAnswer, handleIceCandidate, sendInput, sendClipboard, setQuality, getPc, disconnect, getFtChannel, getTerminalChannel: () => terminalChRef.current };
}
