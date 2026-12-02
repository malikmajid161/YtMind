export function extensionAvailable(api = globalThis.chrome) {
  try {
    return !!api?.runtime?.id && !!api.runtime.getManifest();
  } catch {
    return false;
  }
}
export function listenToExtension(listener, signal, api = globalThis.chrome) {
  try {
    if (signal?.aborted || !extensionAvailable(api)) return false;
    const messages = api.runtime?.onMessage;
    if (!messages?.addListener) return false;
    messages.addListener(listener);
    signal?.addEventListener(
      "abort",
      () => {
        try {
          messages.removeListener(listener);
        } catch {}
      },
      { once: true },
    );
    return true;
  } catch {
    // Chrome can invalidate an old content script while the extension reloads.
    return false;
  }
}
export function contextMessage(message) {
  return /extension context invalidated/i.test(String(message))
    ? "YTMind was updated. Refresh this YouTube page and reopen YTMind; your saved history is retained."
    : String(message);
}
