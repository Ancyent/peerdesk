/** The pointer of the machine being viewed, drawn over its picture: the picture
 *  comes without it. */
export function RemotePointer({ left, top, scale = 1, theirs }: {
  left: number; top: number;
  /** How much the picture is zoomed: the pointer keeps its size. */
  scale?: number;
  /** This viewer has a pointer of its own, so the two must look different. */
  theirs: boolean;
}) {
  return (
    <svg
      data-testid="remote-pointer" width="20" height="20" viewBox="0 0 24 24" aria-hidden
      style={{
        position: 'absolute', left, top, transformOrigin: '0 0', transform: scale === 1 ? undefined : `scale(${1 / scale})`,
        pointerEvents: 'none', zIndex: 6, filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.7))',
      }}
    >
      <path d="M3 2 L3 20 L8 15 L11 21 L14 20 L11 14 L18 14 Z" fill={theirs ? '#ffb454' : '#fff'} stroke="#000" strokeWidth="1.5" />
    </svg>
  );
}
