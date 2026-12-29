import { useCallback, useEffect, useRef, useState } from "react";
import { Lock, Mic, Pause, Play, SendHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { hapticSuccess, hapticTick } from "@/lib/haptics";
import { messengerApi } from "@/services/messengerApi";
import type { Attachment } from "../types";
import { VoicePlayer } from "../VoicePlayer";
import { WaveformRenderer } from "../core/waveformRenderer";
import { getVoiceRate } from "../core/voiceRate";
import {
  agcPeak,
  createAgc,
  livePeak,
  rmsFromTimeDomain,
  storedPeak,
  VOICE_MAX_BYTES,
  VOICE_MAX_SECONDS,
  extensionForMime,
  extractWaveform,
  formatVoiceTime,
  pickVoiceMimeType,
} from "../voice";

// ─── Voice recorder ────────────────────────────────────────────────────────
// Telegram's gesture, with its hard edge cases:
//
//   press the mic  → recording starts (the permission prompt is the only async
//                    step, and a release during it opens a hands-free recording
//                    instead of silently doing nothing);
//   release        → send;
//   slide left     → release cancels;
//   slide up       → lock: the finger can leave, the recording continues;
//   five minutes   → stop and send by itself.
//
// While recording the composer row is covered by the recording bar. Its
// waveform is written straight to the DOM in a rAF loop — 40 bars, no React
// state per frame — and the sent waveform is recomputed from the finished file,
// so the receiver draws what the sender actually recorded.

interface Props {
  /** Called with the uploaded attachment; the parent sends the message. */
  onSend: (attachment: Attachment) => void;
  /** The composer is busy (sending/uploading) — the mic stays inert. */
  disabled?: boolean;
  /** Hides the mic entirely (editing an existing message, for instance). */
  hidden?: boolean;
  /**
   * The recorder owns the composer row — while recording and while a draft is
   * held. The parent then makes the input inert (no click, no Tab focus, out of
   * the a11y tree), the way Telegram's record bar disables the composer.
   */
  onRowLockChange?: (locked: boolean) => void;
}

import {
  CANCEL_DISTANCE_PX,
  LOCK_DISTANCE_PX,
  MIN_SENT_SECONDS,
  RECORD_TIMESLICE_MS,
  WAVE_WARMUP_MS,
  TICK_MS,
  BAR_INTERVAL_MS,
  settleChunks,
  getAudioContext,
  describePermissionError,
  type Phase,
  type VoiceDraft,
} from "./voiceRecorderUtils";

export function VoiceRecorder({ onSend, disabled = false, hidden = false, onRowLockChange }: Props) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [locked, setLocked] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  /** Recorded time of the finished segments (pause/resume accumulates here). */
  const accumulatedMsRef = useRef(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [draft, setDraft] = useState<VoiceDraft | null>(null);
  const draftRef = useRef<VoiceDraft | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef<string>("");
  const startedAtRef = useRef(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rafRef = useRef<number | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveRendererRef = useRef<WaveformRenderer | null>(null);
  const liveBarsRef = useRef<number[]>([]);
  const lastBarAtRef = useRef(0);
  /** Total recorded time: finished segments plus the current one. */
  const elapsedMs = useCallback(() => (
    accumulatedMsRef.current + (pausedRef.current ? 0 : performance.now() - startedAtRef.current)
  ), []);
  const warmupUntilRef = useRef(0);
  const agcRef = useRef(createAgc());
  const phaseRef = useRef<Phase>("idle");
  const lockedRef = useRef(false);
  const cancelRef = useRef(false);
  const pressRef = useRef<{ x: number; y: number; active: boolean } | null>(null);
  /** A release that happened while the permission prompt was open. */
  const releasedWhileRequestingRef = useRef(false);
  const finishingRef = useRef(false);

  phaseRef.current = phase;
  lockedRef.current = locked;
  cancelRef.current = cancelArmed;

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const stopPreview = useCallback((revoke: boolean) => {
    const audio = previewAudioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
    }
    previewAudioRef.current = null;
    setPreviewPlaying(false);
    if (revoke && previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
      setPreviewUrl(null);
    }
  }, []);

  const teardown = useCallback(() => {
    stopPreview(true);
    pausedRef.current = false;
    accumulatedMsRef.current = 0;
    if (tickRef.current !== null) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    try {
      sourceRef.current?.disconnect();
    } catch {
      /* already disconnected */
    }
    sourceRef.current = null;
    analyserRef.current = null;
    stopTracks();
    recorderRef.current = null;
    pressRef.current = null;
    releasedWhileRequestingRef.current = false;
    liveBarsRef.current = [];
  }, [stopPreview, stopTracks]);

  const reset = useCallback(() => {
    teardown();
    setPhase("idle");
    setLocked(false);
    setCancelArmed(false);
    setPaused(false);
    setElapsed(0);
    onRowLockChange?.(false);
  }, [onRowLockChange, teardown]);

  useEffect(
    () => () => {
      teardown();
    },
    [teardown],
  );

  // ── Stop, then send or drop ──────────────────────────────────────────────
  const finish = useCallback(
    async (send: boolean) => {
      if (finishingRef.current) return;
      const recorder = recorderRef.current;
      if (!recorder) {
        reset();
        return;
      }
      finishingRef.current = true;

      const duration = elapsedMs() / 1000;
      const stopped = settleChunks(recorder);
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        /* already stopped */
      }
      await stopped;

      const mime = mimeRef.current;
      const chunks = chunksRef.current;
      chunksRef.current = [];
      const liveBars = [...liveBarsRef.current];
      teardown();

      if (chunks.length === 0) {
        finishingRef.current = false;
        if (send && duration >= MIN_SENT_SECONDS) toast.error("Запись не сохранилась — микрофон отключился");
        reset();
        return;
      }
      if (!send || duration < MIN_SENT_SECONDS) {
        finishingRef.current = false;
        reset();
        return;
      }

      const type = mime.split(";")[0] || "audio/webm";
      const blob = new Blob(chunks, { type });
      if (blob.size > VOICE_MAX_BYTES) {
        finishingRef.current = false;
        reset();
        toast.error("Голосовое слишком длинное для отправки");
        return;
      }

      setPhase("uploading");
      const extension = extensionForMime(mime);
      const file = new File([blob], `voice-${Date.now()}.${extension}`, { type });
      try {
        const waveform = (await extractWaveform(blob)) ?? liveBars;
        const uploaded = await messengerApi.uploadFile(file);
        onSend({
          url: uploaded.path,
          type: "audio",
          name: file.name,
          size: blob.size,
          mime: type,
          meta: JSON.stringify({ voice: true, duration, waveform }),
        });
        hapticSuccess();
      } catch (error) {
        // The server's own reason is worth surfacing: a rejected container, an
        // expired session and a size cap all look identical without it.
        const detail = error instanceof Error && error.message ? ` — ${error.message}` : "";
        console.warn("[voice] upload failed", { name: file.name, mime: type, size: blob.size }, error);
        toast.error(`Не удалось отправить голосовое${detail}`);
      } finally {
        finishingRef.current = false;
        reset();
      }
    },
    [elapsedMs, onSend, reset, teardown],
  );

  /**
   * Stop the recorder and keep the note in the composer instead of sending it.
   *
   * This is what happens when the page is hidden mid-recording: auto-sending a
   * note the reader did not finish is worse than keeping it where they left it.
   */
  const capture = useCallback(async () => {
    if (finishingRef.current) return;
    const recorder = recorderRef.current;
    if (!recorder) {
      reset();
      return;
    }
    finishingRef.current = true;

    const duration = elapsedMs() / 1000;
    const settled = settleChunks(recorder);

    try {
      if (recorder.state !== "inactive") {
        try {
          recorder.requestData?.();
        } catch {
          /* not implemented everywhere */
        }
        recorder.stop();
      }
    } catch {
      /* already stopped */
    }
    await settled;

    const mime = mimeRef.current;
    const liveBars = [...liveBarsRef.current];
    teardown();
    finishingRef.current = false;

    const type = mime.split(";")[0] || "audio/webm";
    const blob = new Blob(chunksRef.current, { type });
    if (blob.size === 0) {
      // The browser killed the recorder before it handed anything over. Say so
      // instead of making the recording disappear without a word.
      if (duration >= MIN_SENT_SECONDS) toast.error("Запись не сохранилась — микрофон отключился");
      reset();
      return;
    }
    if (duration < MIN_SENT_SECONDS) {
      reset();
      return;
    }

    const waveform = (await extractWaveform(blob)) ?? liveBars;
    // The draft bar takes the composer row over; a focused editor would keep
    // the soft keyboard up, resizing the row under the bar.
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
      active.blur();
    }
    if (draftRef.current) URL.revokeObjectURL(draftRef.current.url);
    const next: VoiceDraft = { blob, mime, duration, waveform, url: URL.createObjectURL(blob) };
    draftRef.current = next;
    setDraft(next);
    setPhase("ready");
    // Already locked since the recording started; a draft keeps it locked.
    hapticTick(6);
  }, [elapsedMs, reset, teardown]);

  const discardDraft = useCallback(() => {
    if (draftRef.current) URL.revokeObjectURL(draftRef.current.url);
    draftRef.current = null;
    setDraft(null);
    reset();
  }, [reset]);

  const sendDraft = useCallback(async () => {
    const current = draftRef.current;
    if (!current) return;
    setPhase("uploading");
    const extension = extensionForMime(current.mime);
    const type = current.mime.split(";")[0] || "audio/webm";
    const file = new File([current.blob], `voice-${Date.now()}.${extension}`, { type });
    try {
      const uploaded = await messengerApi.uploadFile(file);
      onSend({
        url: uploaded.path,
        type: "audio",
        name: file.name,
        size: current.blob.size,
        mime: type,
        meta: JSON.stringify({ voice: true, duration: current.duration, waveform: current.waveform }),
      });
      hapticSuccess();
    } catch (error) {
      const detail = error instanceof Error && error.message ? ` — ${error.message}` : "";
      toast.error(`Не удалось отправить голосовое${detail}`);
      setPhase("ready");
      return;
    }
    discardDraft();
  }, [discardDraft, onSend]);

  // ── Sampling: one rAF loop for the live waveform, one tick for the timer ──
  const startLoops = useCallback(() => {
    const analyser = analyserRef.current;
    // Filled with 128 (silence) on purpose: a buffer the analyser never writes
    // must read as silence, not as a full-scale signal (see rmsFromTimeDomain).
    const buffer = analyser ? new Uint8Array(analyser.fftSize).fill(128) : null;

    const frame = () => {
      const now = performance.now();
      if (analyser && buffer && now - lastBarAtRef.current >= BAR_INTERVAL_MS && now >= warmupUntilRef.current) {
        lastBarAtRef.current = now;
        analyser.getByteTimeDomainData(buffer);
        const rms = rmsFromTimeDomain(buffer);
        // Same curve the file-based waveform uses, so the live preview and the
        // delivered bars look like the same voice.
        // Two consumers, two scales: the stored waveform keeps a 6% floor so a
        // silent bar still reads in the message bubble, but the live renderer
        // must get the RAW level — its running maximum starts at 0.05, and a
        // floored 0.06 would normalise to full height before the first sound.
        // Two consumers, two scales: the stored bars keep a 6% floor (silence
        // stays visible in the bubble); the live canvas gets the level through
        // the AGC — gated at zero, attack-limited, slowly decaying — so a quiet
        // voice still fills the pill and no single frame can lock the scale.
        const level = livePeak(rms);
        const shown = agcPeak(level, agcRef.current);
        liveBarsRef.current.push(storedPeak(shown));
        waveRendererRef.current?.pushPeak(shown);
      }
      rafRef.current = requestAnimationFrame(frame);
    };
    rafRef.current = requestAnimationFrame(frame);

    startedAtRef.current = performance.now();
    tickRef.current = setInterval(() => {
      if ((phaseRef.current as Phase) !== "recording" || pausedRef.current) return;
      const seconds = elapsedMs() / 1000;
      setElapsed(seconds);
      if (seconds >= VOICE_MAX_SECONDS) {
        void finish(true);
      }
    }, TICK_MS);
  }, [elapsedMs, finish]);

  /**
   * Pause a locked recording.
   *
   * The captured audio is turned into a local preview: Telegram lets you listen
   * to what you have so far before deciding to send it, and the waveform becomes
   * seekable while paused. Nothing is uploaded until the note is sent.
   */
  const pauseRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") return;

    accumulatedMsRef.current = elapsedMs();
    pausedRef.current = true;
    setPaused(true);
    setElapsed(accumulatedMsRef.current / 1000);

    if (tickRef.current !== null) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    try {
      recorder.requestData();
    } catch {
      /* not implemented everywhere */
    }
    try {
      recorder.pause();
    } catch {
      /* already paused */
    }

    const mime = mimeRef.current.split(";")[0] || "audio/webm";
    const blob = new Blob(chunksRef.current, { type: mime });
    stopPreview(true);
    if (blob.size > 0) {
      const url = URL.createObjectURL(blob);
      previewUrlRef.current = url;
      setPreviewUrl(url);
    }
    waveRendererRef.current?.setSeekable(true);
    waveRendererRef.current?.setProgress(0);
    hapticTick(6);
  }, [elapsedMs, stopPreview]);

  const resumeRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "paused") return;

    stopPreview(true);
    pausedRef.current = false;
    setPaused(false);
    try {
      recorder.resume();
    } catch {
      /* already recording */
    }
    waveRendererRef.current?.setSeekable(false);
    waveRendererRef.current?.setProgress(undefined);
    startLoops();
    hapticTick(6);
  }, [startLoops, stopPreview]);

  const togglePreview = useCallback(() => {
    const audio = previewAudioRef.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    audio.playbackRate = getVoiceRate();
    audio.preservesPitch = true;
    void audio.play().catch(() => setPreviewPlaying(false));
  }, []);

  // The preview writes its position into the same renderer, so the paused bar
  // looks and behaves like a played voice note (seek included).
  useEffect(() => {
    if (!previewPlaying) return;
    let raf = 0;
    const tick = () => {
      const audio = previewAudioRef.current;
      if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
        waveRendererRef.current?.setProgress(audio.currentTime / audio.duration);
        setElapsed(audio.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [previewPlaying]);

  const cancel = useCallback(() => {
    hapticTick(10);
    void finish(false);
  }, [finish]);

  // ── Start ────────────────────────────────────────────────────────────────
  const start = useCallback(async () => {
    if (phaseRef.current !== "idle" || disabled) return;
    // On an insecure origin (a phone on http://192.168.x.x) the browser hides
    // `mediaDevices` entirely — saying "this browser cannot record" there is a
    // lie, and the fix is an https address, not another browser.
    if (!window.isSecureContext) {
      toast.error("Запись работает только по HTTPS или на localhost — открой https-адрес стенда");
      return;
    }
    const mime = pickVoiceMimeType();
    if (mime === null) {
      toast.error("Этот браузер не умеет записывать звук (нужен Safari 14.5+ или свежий Chrome)");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("Браузер не даёт доступ к микрофону");
      return;
    }

    setPhase("requesting");
    releasedWhileRequestingRef.current = false;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        // Telegram records raw (`getUserMedia({ audio: true })`): its waveform is
        // honest about silence. Browser AGC is the thing that "pumps" — it lifts
        // room tone to full scale the moment the room is quiet, which is exactly
        // the wave that grew by itself. Noise suppression stays (it removes the
        // steady hiss, so the dots really are dots).
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      });
    } catch (error) {
      releasedWhileRequestingRef.current = false;
      setPhase("idle");
      toast.error(describePermissionError(error));
      return;
    }
    if ((phaseRef.current as Phase) !== "requesting") {
      // The user left while the prompt was open.
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    streamRef.current = stream;
    chunksRef.current = [];
    liveBarsRef.current = [];
    lastBarAtRef.current = 0;
    warmupUntilRef.current = performance.now() + WAVE_WARMUP_MS;
    agcRef.current = createAgc();

    // Safari refuses `new MediaRecorder(stream, { mimeType })` in some versions
    // even when `isTypeSupported` says yes, so the requested container is a
    // preference, not a demand: retry with the browser's own default.
    let recorder: MediaRecorder | null = null;
    const optionSets: (MediaRecorderOptions | undefined)[] = mime ? [{ mimeType: mime }, undefined] : [undefined];
    for (const options of optionSets) {
      try {
        recorder = new MediaRecorder(stream, options);
        break;
      } catch {
        recorder = null;
      }
    }
    if (!recorder) {
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setPhase("idle");
      toast.error("Не удалось начать запись в поддерживаемом формате");
      return;
    }

    // What the browser ACTUALLY opened wins: Safari records mp4/AAC even when
    // nothing was requested, and labelling that file "audio/webm" would upload
    // a lie (wrong extension, wrong mime) and break playback for the receiver.
    mimeRef.current = recorder.mimeType || mime || "";
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onerror = () => {
      toast.error("Запись прервалась");
      void finish(false);
    };
    // Periodic slices: see RECORD_TIMESLICE_MS — they are the difference
    // between "the last quarter second is missing" and "the note is gone" when
    // the OS freezes the page. The assembly waits for the tail, so slicing
    // never costs the end of the note.
    recorder.start(RECORD_TIMESLICE_MS);
    recorderRef.current = recorder;

    // Live levels. Failure to build the analyser must not break recording.
    try {
      const context = getAudioContext();
      if (context) {
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        const source = context.createMediaStreamSource(stream);
        source.connect(analyser);
        sourceRef.current = source;
        analyserRef.current = analyser;
      }
    } catch {
      analyserRef.current = null;
    }

    setPhase("recording");
    setElapsed(0);
    onRowLockChange?.(true);
    hapticTick(8);
    startLoops();
  }, [disabled, finish, onRowLockChange, startLoops]);

  // The live waveform is a canvas (Telegram's renderer): 3px rounded bars that
  // scroll from the right, silence as a dot. It is created once the bar mounts,
  // then fed by the sampling loop above.
  useEffect(() => {
    if (phase !== "recording") return;
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    let renderer: WaveformRenderer | null = null;
    try {
      renderer = new WaveformRenderer(canvas);
    } catch {
      return; // no 2d context: the timer and the hint still work
    }
    renderer.setSeekable(false);
    renderer.onSeek = (progress) => {
      const audio = previewAudioRef.current;
      if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      audio.currentTime = progress * audio.duration;
    };
    waveRendererRef.current = renderer;
    liveBarsRef.current.forEach((value) => renderer?.pushPeak(value / 100));
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          const rect = canvas.getBoundingClientRect();
          renderer?.handleResize(rect.width, rect.height);
        })
      : null;
    observer?.observe(canvas);
    return () => {
      observer?.disconnect();
      renderer?.destroy();
      waveRendererRef.current = null;
    };
  }, [phase]);

  // A release that arrives while the permission prompt is still open opens a
  // hands-free recording: the user asked to record, and the prompt is ours to
  // wait for. Releasing later stops it through the send button.
  useEffect(() => {
    if (phase === "recording" && releasedWhileRequestingRef.current && !locked) {
      releasedWhileRequestingRef.current = false;
      setLocked(true);
    }
  }, [phase, locked]);

  // ── The gesture ──────────────────────────────────────────────────────────
  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    // Safari throws for a pointer id that is no longer active (and a test, or a
    // released finger, has exactly such an id). The gesture works regardless:
    // the move/up listeners live on the window.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* not capturable */
    }
    // Drop the keyboard: the recording bar takes the row over, and a soft
    // keyboard would both cover it and keep the composer focused.
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
      active.blur();
    }
    pressRef.current = { x: event.clientX, y: event.clientY, active: true };
    setLocked(false);
    setCancelArmed(false);
    void start();
  }, [start]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const press = pressRef.current;
      if (!press?.active) return;
      const dx = event.clientX - press.x;
      const dy = event.clientY - press.y;
      if (!lockedRef.current && dy < -LOCK_DISTANCE_PX) {
        setLocked(true);
        hapticTick(10);
        return;
      }
      if (!lockedRef.current) setCancelArmed(dx < -CANCEL_DISTANCE_PX);
    };

    const onUp = () => {
      const press = pressRef.current;
      if (!press?.active) return;
      press.active = false;
      if ((phaseRef.current as Phase) === "requesting") {
        // Still waiting for the permission prompt — decide when it resolves.
        releasedWhileRequestingRef.current = true;
        return;
      }
      if ((phaseRef.current as Phase) !== "recording") return;
      if (lockedRef.current) return; // locked: the buttons take over
      if (cancelRef.current) cancel();
      else void finish(true);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [cancel, finish]);

  // Leaving the page mid-recording must not leave the microphone hot — and it
  // must not send a note the reader never finished. The recording stops and
  // stays in the composer: play it, send it, or throw it away.
  useEffect(() => {
    if (phase !== "recording") return;
    const onHidden = () => {
      if (document.visibilityState !== "hidden") return;
      void capture();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [phase, capture]);

  // The pending recording holds an object URL; the component owns it.
  useEffect(() => () => {
    if (draftRef.current) URL.revokeObjectURL(draftRef.current.url);
  }, []);

  if (hidden) return null;

  const recording = phase === "recording" || phase === "requesting";
  const busy = phase === "uploading";
  const ready = phase === "ready" && draft !== null;

  if (ready && draft) {
    return (
      <div className="voice-record is-ready">
        <button
          type="button"
          className="voice-record-cancel"
          onClick={discardDraft}
          aria-label="Удалить запись"
          title="Удалить"
        >
          <Trash2 size={16} />
        </button>
        <div className="voice-record-preview">
          <VoicePlayer
            variant="draft"
            attachment={{
              url: draft.url,
              type: "audio",
              name: "voice",
              size: draft.blob.size,
              mime: draft.mime.split(";")[0] || "audio/webm",
              meta: JSON.stringify({ voice: true, duration: draft.duration, waveform: draft.waveform }),
            }}
            src={draft.url}
            from="черновик"
          />
        </div>
        <button
          type="button"
          className="composer-mic is-action is-send"
          onClick={() => void sendDraft()}
          aria-label="Отправить голосовое"
          title="Отправить"
        >
          <SendHorizontal size={16} />
        </button>
      </div>
    );
  }

  if (!recording && !busy) {
    return (
      <button
        type="button"
        className="composer-mic"
        disabled={disabled}
        aria-label="Записать голосовое"
        title="Голосовое сообщение"
        onPointerDown={handlePointerDown}
      >
        <Mic size={17} />
      </button>
    );
  }

  return (
    <div className={`voice-record${locked ? " is-locked" : ""}${cancelArmed ? " is-cancelling" : ""}${busy ? " is-busy" : ""}`}>
      <button
        type="button"
        className="voice-record-cancel"
        onClick={cancel}
        aria-label="Отменить запись"
        title="Отменить"
      >
        <Trash2 size={16} />
      </button>

      <div className="voice-record-pill">
        {paused ? (
          <button
            type="button"
            className="voice-record-play"
            onClick={togglePreview}
            aria-label={previewPlaying ? "Пауза прослушивания" : "Прослушать запись"}
            title={previewPlaying ? "Пауза" : "Прослушать"}
          >
            {previewPlaying ? <Pause size={12} /> : <Play size={12} />}
          </button>
        ) : (
          <span className="voice-record-dot" aria-hidden="true" />
        )}
        <span className="voice-record-time" aria-live="off">{formatVoiceTime(elapsed)}</span>
        {locked && <Lock size={12} className="voice-record-lock" aria-label="Запись закреплена" />}
        <canvas ref={waveCanvasRef} className="voice-record-canvas" aria-hidden="true" />
        {!paused && (
          <span className="voice-record-hint" aria-live="polite">
            {cancelArmed ? "Отпусти — отмена" : locked ? "" : "← отмена · ↑ закрепить"}
          </span>
        )}
      </div>

      <div className="voice-record-actions">
        {/* Pause is only reachable once the recording is locked: while a finger
            holds the mic there is nothing to tap it with. */}
        {locked && (
          <button
            type="button"
            className="composer-mic is-action is-ghost"
            onClick={paused ? resumeRecording : pauseRecording}
            aria-label={paused ? "Продолжить запись" : "Пауза записи"}
            title={paused ? "Продолжить" : "Пауза"}
          >
            {paused ? <Mic size={16} /> : <Pause size={16} />}
          </button>
        )}
        <button
          type="button"
          className={`composer-mic is-action${locked ? " is-send" : ""}`}
          onClick={locked ? () => void finish(true) : undefined}
          aria-label={locked ? "Отправить голосовое" : "Идёт запись"}
          title={locked ? "Отправить" : undefined}
        >
          {busy ? <span className="voice-record-spinner" aria-hidden="true" /> : locked ? <SendHorizontal size={16} /> : <Mic size={17} />}
        </button>
      </div>

      {previewUrl && (
        // The unfinished recording, playable and seekable while paused.
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <audio
          ref={previewAudioRef}
          src={previewUrl}
          preload="auto"
          onPlay={() => setPreviewPlaying(true)}
          onPause={() => setPreviewPlaying(false)}
          onEnded={() => {
            setPreviewPlaying(false);
            waveRendererRef.current?.setProgress(1);
          }}
          className="voice-record-preview-audio"
        />
      )}
    </div>
  );
}
