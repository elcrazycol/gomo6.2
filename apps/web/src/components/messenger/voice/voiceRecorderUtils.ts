export const CANCEL_DISTANCE_PX = 110;
export const LOCK_DISTANCE_PX = 70;
/** Shorter than this is a mis-tap, not a message. */
export const MIN_SENT_SECONDS = 0.6;
/** Grace for a final `dataavailable` after the recorder reports it stopped. */
export const CHUNK_GRACE_MS = 100;
/** Ceiling for the whole wait — a silent recorder must never hang the UI. */
export const CHUNK_HARD_MS = 600;

/**
 * How often the recorder hands its buffered audio over.
 *
 * A timeslice is not about streaming (the live waveform comes from the
 * analyser): it is what survives a page that is frozen mid-recording. iOS
 * suspends the tab the moment it is hidden and the recorder's in-memory buffer
 * goes with it — with no slices there is nothing left to keep and the note is
 * lost. Every 250ms means losing at most the last quarter second instead.
 */
export const RECORD_TIMESLICE_MS = 250;
/**
 * The first moments of a recording are not the voice: opening the microphone
 * (and auto-gain settling) produces a click/thump that is genuinely loud.
 * Nothing is drawn for this long — the audio itself still records it.
 */
export const WAVE_WARMUP_MS = 350;

/**
 * Resolve when the recorder's chunks have stopped arriving.
 *
 * Order-independent on purpose: iOS and WebKit stop the recorder BY THEMSELVES
 * when the page is hidden, so by the time the visibility handler runs the
 * recorder may already be `inactive` and its `stop` event long gone — waiting
 * for that event would hang forever and the recording would simply vanish.
 */
export function settleChunks(recorder: MediaRecorder): Promise<void> {
  const wasActive = recorder.state !== "inactive";
  return new Promise((resolve) => {
    let done = false;
    let ceiling: ReturnType<typeof setTimeout> | null = null;
    const finishSettle = () => {
      if (done) return;
      done = true;
      if (ceiling !== null) clearTimeout(ceiling);
      try {
        recorder.removeEventListener("stop", onStop);
      } catch {
        /* not a full EventTarget — the promise must still resolve */
      }
      resolve();
    };
    // Hoisted: the finalizer above detaches it (mutual reference).
    function onStop() {
      setTimeout(finishSettle, CHUNK_GRACE_MS);
    }
    if (wasActive) {
      recorder.addEventListener("stop", onStop);
      ceiling = setTimeout(finishSettle, CHUNK_HARD_MS);
    } else {
      // Already stopped (or never started): give a trailing chunk its grace.
      setTimeout(finishSettle, CHUNK_GRACE_MS);
    }
  });
}
export const TICK_MS = 100;
export const BAR_INTERVAL_MS = 70;

export type Phase = "idle" | "requesting" | "recording" | "uploading" | "ready";

/**
 * One AudioContext for every recording.
 *
 * Chrome caps how many can coexist and a context created later may start
 * suspended; a suspended analyser reports no data at all, which is how the live
 * waveform ended up pinned to the ceiling on a second recording. One context,
 * resumed on demand, removes that whole class of failure.
 */
let audioContext: AudioContext | null = null;

export function getAudioContext(): AudioContext | null {
  const Ctor = typeof window === "undefined"
    ? undefined
    : window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioContext || audioContext.state === "closed") {
    try {
      audioContext = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioContext.state === "suspended") void audioContext.resume().catch(() => undefined);
  return audioContext;
}

/** A finished recording that has not been sent: it lives in the composer. */
export type VoiceDraft = {
  blob: Blob;
  mime: string;
  duration: number;
  waveform: number[];
  url: string;
};

export function describePermissionError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Нет доступа к микрофону — разреши его в настройках браузера";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "Микрофон не найден";
  }
  if (!window.isSecureContext) {
    return "Запись звука работает только по HTTPS или на localhost";
  }
  return "Не удалось начать запись";
}

