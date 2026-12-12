/** Acquire the video-only stream for a single user-initiated tracking session. */
export async function openTrackingCamera(
  devices: Pick<MediaDevices, 'getUserMedia'>,
  permissions: Pick<Permissions, 'query'> | undefined,
  isCurrent: () => boolean,
): Promise<MediaStream> {
  const constraints: MediaStreamConstraints = {
    video: {
      width: { ideal: 640 },
      height: { ideal: 480 },
      facingMode: 'user',
      frameRate: { ideal: 30 },
    },
    audio: false,
  };
  try {
    return await devices.getUserMedia(constraints);
  } catch (error) {
    // Chromium can time out while AVFoundation releases the permission preview.
    // Its failed request yields no track. Reopen once under the existing grant.
    if (!(error instanceof DOMException) || error.name !== 'AbortError' ||
        error.message !== 'Timeout starting video source' || !isCurrent()) {
      throw error;
    }
    const grant = await permissions?.query({ name: 'camera' as PermissionName }).catch(() => undefined);
    if (grant?.state !== 'granted' || !isCurrent()) throw error;
    return devices.getUserMedia(constraints);
  }
}
