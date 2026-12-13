/** Saves the frame on screen as a PNG, through the browser's download. */
export function saveScreenshot(video: HTMLVideoElement | null): void {
  if (!video?.videoWidth) return;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d')?.drawImage(video, 0, 0);
  canvas.toBlob(blob => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `peerdesk-${Date.now()}.png`;
    a.click();
    URL.revokeObjectURL(url);
  });
}
