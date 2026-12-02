export function extractFrame(video, maxWidth = 320) {
  if (!video?.videoWidth || video.readyState < 2) {
    throw new Error("Wait for the video player to load and try again.");
  }
  const canvas = document.createElement("canvas");
  const scale = Math.min(
    1,
    maxWidth / Math.max(video.videoWidth, video.videoHeight),
  );
  canvas.width = Math.max(8, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(8, Math.round(video.videoHeight * scale));
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return {
    timestamp: video.currentTime,
    image: canvas.toDataURL("image/jpeg", 0.72),
  };
}
