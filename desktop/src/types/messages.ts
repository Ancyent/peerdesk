// web/src/types/messages.ts
export type SignalingMessage =
  | { type: 'join'; peer_id: string; password: string; token?: string; ticket?: string }
  | { type: 'joined'; viewer_id: string }
  | { type: 'offer'; sdp: string }
  | { type: 'answer'; sdp: string }
  | { type: 'ice_candidate'; candidate: RTCIceCandidateInit }
  | { type: 'error'; code: string }
  | { type: 'registered'; peer_id: string }
  | { type: 'agent_disconnected' }
  | { type: 'session_taken_over'; by_name?: string }
  | { type: 'viewer_pending'; viewer_id: string; remote_ip: string }
  | { type: 'approved' }
  | { type: 'denied'; reason: string }
  | { type: 'switch_display'; index: number }
  | { type: 'display_list'; displays: Array<{ index: number; width: number; height: number; is_primary: boolean }> }
  | { type: 'request_challenge'; peer_id: string }
  | { type: 'challenge'; nonce: string }
  | { type: 'auth_response'; peer_id: string; response: string; token?: string; ticket?: string }
  // `clipboard` is absent from agents older than clipboard sync, which never
  // synced: read absence as "no clipboard", unlike the other three.
  | { type: 'capabilities'; input: boolean; file_transfer: boolean; terminal: boolean; clipboard?: boolean; audio?: boolean };
