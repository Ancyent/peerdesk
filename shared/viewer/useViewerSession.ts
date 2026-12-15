import { useCallback, useEffect, useRef, useState } from 'react';
import { displayToShow } from './displayToShow';
import type { DisplayInfo } from './displays';
import { PRESETS, type QualitySettings } from './quality';
import { useReconnect } from './reconnect';
import { usePeerLink } from './usePeerLink';
import { useSignaling } from './useSignaling';
import type { VideoFormat } from './videoFormat';
import { failureOf, type Failure } from './viewerErrors';

/** What both viewers exchange with the signaling server. */
export type ViewerMessage =
  | { type: 'join'; peer_id: string; password: string; token?: string; ticket?: string; resume?: string }
  | { type: 'request_challenge'; peer_id: string }
  | { type: 'challenge'; nonce: string }
  | { type: 'auth_response'; peer_id: string; response: string; token?: string; ticket?: string; resume?: string }
  | { type: 'joined'; viewer_id?: string }
  | { type: 'offer'; sdp: string }
  | { type: 'answer'; sdp: string }
  | { type: 'ice_candidate'; candidate: RTCIceCandidateInit }
  | { type: 'error'; code: string }
  | { type: 'denied'; reason?: string }
  | { type: 'agent_disconnected' }
  | { type: 'session_taken_over'; by_name?: string }
  | { type: 'session_ended'; idle?: boolean }
  | { type: 'switch_display'; index: number }
  | { type: 'display_list'; displays: DisplayInfo[] }
  | { type: 'session_mode'; mode: 'gui' | 'terminal' }
  // `clipboard` and `audio` are absent from agents older than those features,
  // which never had them: absence means no, unlike for the other three.
  | { type: 'capabilities'; input: boolean; file_transfer: boolean; terminal: boolean; clipboard?: boolean; audio?: boolean; ctrl_alt_del?: boolean; own_pointer?: boolean; os?: string };

export interface Capabilities {
  input: boolean; file_transfer: boolean; terminal: boolean; clipboard: boolean; audio: boolean;
  /** Undefined for an older agent, which never said. */
  ctrlAltDel?: boolean;
  /** A viewer can have a pointer of its own there. */
  ownPointer: boolean;
  /** The machine is a Mac. False too for an older agent, which never said. */
  mac: boolean;
}

/** - `asking`: the request is on its way, the password is being checked.
 *  - `opening`: accepted; the direct connection is being made.
 *  - `lost`: it was there and went away; it is being brought back.
 *  - `taken`: someone else got the machine. `ended`: someone there ended it. */
export type SessionPhase = 'idle' | 'asking' | 'opening' | 'connected' | 'lost' | 'taken' | 'ended' | 'failed';

/** An answer slower than this comes from a person, not from the server. */
export const WAITING_AFTER_MS = 2_500;
/** The socket has to open within this. */
export const SERVER_MS = 15_000;
/** The host gives someone 60 s to accept; past that nobody will answer. */
export const ANSWER_MS = 75_000;
/** Between being accepted and the direct connection being up. */
export const OPEN_MS = 20_000;

const UNREACHABLE: Failure = { kind: 'other', key: 'viewer:errors.signalingUnreachable', retryable: true };
const NO_LINK: Failure = { kind: 'other', key: 'viewer:errors.remoteUnreachable', retryable: true };
const NO_ANSWER: Failure = { kind: 'notAnswering', key: 'viewer:errors.machineNotFound', retryable: true };
const COULD_NOT_ASK: Failure = { kind: 'other', key: 'viewer:errors.crypto', retryable: false };

export type SendFn = (msg: ViewerMessage) => void;

export interface ViewerSessionOptions {
  url: string;
  iceServers: () => Promise<RTCIceServer[]>;
  onClipboard?: (raw: unknown) => void;
  /** There is still something to ask with. Without it, a session that would ask
   *  again goes back to the start instead. */
  canAsk?: () => boolean;
  /** Starts a request from the beginning. Runs again for every reconnect. */
  ask: (send: SendFn) => void | Promise<void>;
  /** Answers the server's challenge, for a client that logs in with one. */
  answerChallenge?: (nonce: string, send: SendFn) => Promise<void>;
  /** The connection is about to close under a picture someone is looking at. */
  onLosing?: () => void;
  /** The host accepted: the password was right. */
  onJoined?: () => void;
  onFailed?: (f: Failure) => void;
  /** The picture to ask for first. */
  startQuality?: QualitySettings;
  /** How the picture may arrive, read for every connection. */
  videoFormat?: () => VideoFormat;
}

/** One session with a machine, from the request to the end, for both viewers.
 *
 *  The server link and the direct connection fail separately. While the direct
 *  one is up the session is up, whatever happens to the other. */
export function useViewerSession(options: ViewerSessionOptions) {
  const opts = useRef(options);
  opts.current = options;

  const [phase, setPhaseState] = useState<SessionPhase>('idle');
  const phaseRef = useRef<SessionPhase>('idle');
  const [slow, setSlow] = useState(false);
  const setPhase = useCallback((p: SessionPhase) => { phaseRef.current = p; setPhaseState(p); }, []);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [takenBy, setTakenBy] = useState<string | null>(null);
  /** It ended because nothing was done in it, not because someone did. */
  const [idledOut, setIdledOut] = useState(false);
  const [mode, setMode] = useState<'gui' | 'terminal'>('gui');
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [display, setDisplay] = useState(0);
  // The screen asked for in this session; null until the host listed them.
  const showing = useRef<number | null>(null);
  const toldHost = useRef(false);
  const [quality, setQualityState] = useState<QualitySettings>(options.startQuality ?? PRESETS.balanced);
  const qualityRef = useRef(quality);

  // The server still knows this viewer and the host: a new offer gets there.
  const linked = useRef(false);
  const [serverLink, setServerLink] = useState(false);
  const setLinked = (on: boolean) => { linked.current = on; setServerLink(on); };
  // The server's name for this session. Sent when coming back by itself, so
  // the server does not take the host from whoever got it meanwhile.
  const viewerId = useRef<string | null>(null);
  // Bumped whenever a request starts or everything stops; an answer prepared
  // for an older one (a ticket on its way, a password check) is dropped.
  const request = useRef(0);
  const deadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const waitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Someone there had to accept this session. If nobody did, a slow answer
  // while it comes back is the network's, not a person's.
  const askedSomeone = useRef(false);

  const link = usePeerLink({
    send: m => tell(m),
    iceServers: () => opts.current.iceServers(),
    videoFormat: () => opts.current.videoFormat?.() ?? 'auto',
    onClipboard: raw => opts.current.onClipboard?.(raw),
    onHost: (raw) => {
      let msg: ViewerMessage;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg?.type === 'capabilities' || msg?.type === 'session_ended') heard(msg);
    },
    onLink: (e) => {
      if (e === 'up') {
        clearTimers();
        reconnector.stop();
        setPhase('connected');
      } else if (phaseRef.current === 'connected') {
        opts.current.onLosing?.();
        setPhase('lost');
        reconnector.lost();
      } else {
        attemptFailed(NO_LINK);
      }
    },
  });

  /** To the host, through the server. Never opens a socket: without the link
   *  it was accepted on, the server would not pass it along. */
  const tell = (m: ViewerMessage) => { if (linked.current) signaling.send(m); };

  const answered = () => { clearTimeout(waitTimer.current); setSlow(false); };
  const clearTimers = () => { clearTimeout(deadline.current); answered(); };

  /** This attempt has `ms` more to make progress. */
  const allow = (ms: number, otherwise: Failure) => {
    clearTimeout(deadline.current);
    if (reconnector.trying) reconnector.expect(ms);
    else deadline.current = setTimeout(() => attemptFailed(otherwise), ms);
  };

  /** Nothing is open or expected any more; the last picture stays. */
  const cut = () => {
    request.current++;
    clearTimers();
    setLinked(false);
    link.close();
    signaling.close();
  };
  const hangUp = () => { cut(); link.disconnect(); };
  const end = () => { reconnector.stop(); hangUp(); setFailure(null); setPhase('idle'); };

  // The last request went signed in but without an access ticket: fetching one
  // failed, as it does while the server restarts.
  const noTicket = useRef(false);

  /** What this request says to the server; nothing once it is not the latest. */
  const sender = (mine: number): SendFn => (m) => {
    if (mine !== request.current) return;
    if (m.type === 'join' || m.type === 'auth_response') noTicket.current = Boolean(m.token) && !m.ticket;
    const resume = reconnector.trying && viewerId.current;
    signaling.send(resume && (m.type === 'join' || m.type === 'auth_response') ? { ...m, resume } : m);
  };

  const attemptFailed = (f: Failure) => {
    // Coming back: try again by itself only when that can change the answer.
    if (reconnector.trying && f.retryable) { answered(); reconnector.failed(); return; }
    if (phaseRef.current === 'connected') return;
    // Already given up: the dialog says so, and a late failure adds nothing.
    if (phaseRef.current === 'lost' && f.retryable) return;
    reconnector.stop();
    hangUp();
    setFailure(f);
    setPhase('failed');
    opts.current.onFailed?.(f);
  };

  const ask = () => {
    if (opts.current.canAsk?.() === false) { end(); return; }
    const mine = ++request.current;
    setLinked(false);
    toldHost.current = false;
    answered();
    link.close();
    // A new socket each time: the server ties a request to the socket.
    signaling.close();
    allow(SERVER_MS, UNREACHABLE);
    Promise.resolve()
      .then(() => opts.current.ask(sender(mine)))
      .catch(() => { if (mine === request.current) attemptFailed(COULD_NOT_ASK); });
  };

  const { phase: retryPhase, reconnector } = useReconnect({
    reoffer: () => {
      if (!linked.current || !signaling.isOpen()) return false;
      startLink();
      return true;
    },
    rejoin: ask,
  });

  const startLink = () => {
    link.startOffer().then(() => link.setQuality(qualityRef.current)).catch((e) => {
      console.warn('Could not prepare the connection', e);
      attemptFailed(NO_LINK);
    });
  };

  /** Not asked for, and not coming back by itself: the host's own word. */
  const over = (why: 'taken' | 'ended') => {
    reconnector.stop();
    if (phaseRef.current === 'connected') opts.current.onLosing?.();
    hangUp();
    setPhase(why);
  };

  const heard = (msg: ViewerMessage) => {
    switch (msg.type) {
      case 'challenge': {
        // Nobody is asking any more.
        if (phaseRef.current !== 'asking' && !reconnector.trying) break;
        const mine = request.current;
        opts.current.answerChallenge?.(msg.nonce, sender(mine))
          .catch(() => { if (mine === request.current) attemptFailed(COULD_NOT_ASK); });
        break;
      }
      case 'joined':
        setLinked(true);
        viewerId.current = msg.viewer_id ?? null;
        answered();
        if (!reconnector.trying) setPhase('opening');
        allow(OPEN_MS, NO_LINK);
        opts.current.onJoined?.();
        startLink();
        break;
      case 'answer':
        link.handleAnswer(msg.sdp).catch(e => console.warn('Answer refused', e));
        break;
      case 'ice_candidate':
        link.handleIceCandidate(msg.candidate).catch(e => console.warn('Candidate refused', e));
        break;
      case 'error':
      case 'denied':
        // About a request. A session that is up has none open.
        if (phaseRef.current !== 'connected') {
          const f = failureOf(msg);
          // Coming back, a session that had access is refused for want of a
          // ticket it could not fetch: the next turn may bring one.
          const fetchFailed = reconnector.trying && f.kind === 'noAccess' && noTicket.current;
          attemptFailed(fetchFailed ? { ...f, retryable: true } : f);
        }
        break;
      case 'agent_disconnected':
        setLinked(false);
        if (phaseRef.current !== 'connected') attemptFailed(NO_ANSWER);
        break;
      case 'session_taken_over':
        over('taken');
        setTakenBy(msg.by_name ?? null);
        break;
      case 'session_ended':
        // Said on both links: the second one finds it over.
        if (phaseRef.current !== 'connected' && phaseRef.current !== 'lost') break;
        over('ended');
        setIdledOut(msg.idle === true);
        break;
      case 'capabilities':
        setCapabilities({
          input: msg.input, file_transfer: msg.file_transfer, terminal: msg.terminal,
          clipboard: msg.clipboard === true, audio: msg.audio === true, ctrlAltDel: msg.ctrl_alt_del, ownPointer: msg.own_pointer === true, mac: msg.os === 'macos',
        });
        break;
      case 'session_mode':
        setMode(msg.mode);
        break;
      case 'display_list': {
        setDisplays(msg.displays);
        const index = displayToShow(msg.displays, showing.current);
        if (index === null || (toldHost.current && index === showing.current)) break;
        toldHost.current = true;
        switchDisplay(index);
        break;
      }
    }
  };

  const signaling = useSignaling<ViewerMessage>(options.url, m => heard(m), () => {
    setLinked(false);
    if (phaseRef.current !== 'connected') attemptFailed(UNREACHABLE);
  }, () => {
    allow(ANSWER_MS, NO_ANSWER);
    clearTimeout(waitTimer.current);
    waitTimer.current = setTimeout(() => {
      if (!reconnector.trying) askedSomeone.current = true;
      setSlow(true);
    }, WAITING_AFTER_MS);
  });

  const switchDisplay = (index: number) => {
    if (!linked.current) return;
    showing.current = index;
    setDisplay(index);
    tell({ type: 'switch_display', index });
  };

  // The functions above read only refs and stable callbacks, so the ones kept
  // from any render do the same; these are stable for effects and children.
  const latest = useRef({ ask, cut, hangUp, end, switchDisplay });
  latest.current = { ask, cut, hangUp, end, switchDisplay };

  // An answer that comes later must not bring back what the dialog says is over.
  useEffect(() => { if (retryPhase === 'gaveUp') latest.current.cut(); }, [retryPhase]);

  /** Asks to connect, from the beginning: a first time, or after it ended. */
  const connect = useCallback(() => {
    reconnector.stop();
    latest.current.hangUp();
    showing.current = null;
    setDisplays([]);
    setCapabilities(null);
    setMode('gui');
    setFailure(null);
    setTakenBy(null);
    setPhase('asking');
    askedSomeone.current = false;
    latest.current.ask();
  }, [reconnector, setPhase]);

  /** Ends everything, whatever was going on. */
  const stop = useCallback(() => latest.current.end(), []);

  const setQuality = useCallback((q: QualitySettings) => {
    qualityRef.current = q;
    setQualityState(q);
    link.setQuality(q);
  }, [link.setQuality]);

  useEffect(() => () => {
    request.current++;
    clearTimeout(deadline.current);
    clearTimeout(waitTimer.current);
  }, []);

  return {
    phase, failure, takenBy, idledOut, mode, capabilities,
    /** The request is taking long enough that someone there has to accept. */
    waiting: slow && (phase === 'asking' || (phase === 'lost' && askedSomeone.current)),
    /** Coming back did not work; only the user can start it again now. */
    gaveUp: phase === 'lost' && retryPhase === 'gaveUp',
    displays, display, quality, link,
    /** The host still hears what goes through the server, a change of screen. */
    serverLink,
    connect, stop, setQuality,
    retry: useCallback(() => reconnector.retry(), [reconnector]),
    switchDisplay: useCallback((index: number) => latest.current.switchDisplay(index), []),
  };
}

export type ViewerSession = ReturnType<typeof useViewerSession>;
