// Adapted from Voice Scribe 0.4.1 by mrrepac (MIT).
export interface RecordingResult { blob: Blob; mime: string }
export interface TapOptions {
  onPcm(block: Float32Array): void;
  onUnavailable?(): void;
  moduleUrl?: () => Promise<string | null>;
}
export type RecorderState = "idle" | "starting" | "recording" | "stopping";

function pickMime(): string {
  for (const mime of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

export class Recorder {
  state: RecorderState = "idle";
  analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private context: AudioContext | null = null;
  private tap: AudioWorkletNode | null = null;
  private flushDone: (() => void) | null = null;
  private chunks: Blob[] = [];
  private mime = "";
  private startedAt = 0;
  private generation = 0;
  private stopping: Promise<RecordingResult | null> | null = null;
  private ducking = false;

  constructor(
    private readonly setRecordingDucking: (active: boolean) => Promise<void>,
    private readonly onInterrupted: (error: Error) => void,
  ) {}

  private async setDucking(active: boolean): Promise<void> {
    if (this.ducking === active) return;
    this.ducking = active;
    try { await this.setRecordingDucking(active); }
    catch (error) { console.warn("Voice Scribe: cannot change playback volume", error); }
  }

  get durationSec(): number {
    return this.state === "idle" || this.state === "starting" ? 0 : Math.max(0, (performance.now() - this.startedAt) / 1000);
  }

  async start(deviceId?: string, tap?: TapOptions): Promise<void> {
    if (this.state !== "idle") throw new Error("RECORDING_ALREADY_STARTED");
    const generation = ++this.generation;
    const stale = () => generation !== this.generation;
    const abort = () => new DOMException("Запись отменена", "AbortError");
    this.state = "starting";
    const base: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true };
    let stream: MediaStream;
    try {
      try {
        const opening = navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...base, deviceId: { exact: deviceId } } : base });
        void this.prepareAudio(tap, generation);
        stream = await opening;
      } catch (error) {
        if (stale()) throw abort();
        // A removed selected microphone may fall back; denied permission does not.
        if (!deviceId || !["NotFoundError", "OverconstrainedError"].includes((error as Error)?.name)) throw error;
        stream = await navigator.mediaDevices.getUserMedia({ audio: base });
      }
      if (stale()) {
        stream.getTracks().forEach(track => track.stop());
        throw abort();
      }
      this.stream = stream;
      const interrupted = () => {
        if (!stale() && (this.state === "starting" || this.state === "recording"))
          this.onInterrupted(new Error("Запись с микрофона прервалась. Проверьте подключение и попробуйте ещё раз."));
      };
      for (const track of stream.getAudioTracks()) track.addEventListener("ended", interrupted, { once: true });
      void this.setDucking(true);
      if (stale()) throw abort();
      this.chunks = [];
      const chunks = this.chunks;
      const mime = pickMime();
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      this.recorder = recorder;
      this.mime = recorder.mimeType || mime || "audio/webm";
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = interrupted;
      this.startedAt = performance.now();
      this.state = "recording";
      recorder.start(500);
      this.connectAudio(stream, tap);
    } catch (error) {
      if (!stale()) this.cancel();
      throw error;
    }
  }

  stop(): Promise<RecordingResult | null> {
    if (this.stopping) return this.stopping;
    if (this.state === "starting") {
      this.cancel();
      return Promise.resolve(null);
    }
    const recorder = this.recorder;
    if (this.state === "idle" || !recorder) return Promise.resolve(null);
    const generation = this.generation;
    const chunks = this.chunks;
    const mime = this.mime;
    this.state = "stopping";
    // Silence incoming samples before raising playback. The buffered tail can still flush.
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = false;
    void this.setDucking(false);
    const run = async (): Promise<RecordingResult | null> => {
      await this.flushTap();
      await new Promise<void>(resolve => {
        const timer = setTimeout(finish, 4000);
        function finish(): void { clearTimeout(timer); resolve(); }
        recorder.onstop = finish;
        recorder.onerror = finish;
        if (recorder.state === "inactive") finish();
        else {
          try { recorder.stop(); }
          catch { finish(); }
        }
      });
      if (generation !== this.generation) return null;
      this.release();
      this.state = "idle";
      this.recorder = null;
      this.chunks = [];
      const blob = new Blob(chunks, { type: mime });
      return blob.size ? { blob, mime } : null;
    };
    this.stopping = run().finally(() => {
      if (generation === this.generation) this.stopping = null;
    });
    return this.stopping;
  }

  cancel(): void {
    this.generation++;
    const recorder = this.recorder;
    if (recorder && recorder.state !== "inactive") {
      try { recorder.stop(); } catch { /* tracks are still released below */ }
    }
    this.release();
    void this.setDucking(false);
    this.state = "idle";
    this.recorder = null;
    this.chunks = [];
    this.stopping = null;
  }

  private async prepareAudio(options: TapOptions | undefined, generation: number): Promise<void> {
    let context: AudioContext | null = null;
    try {
      context = new AudioContext(options ? { sampleRate: 16000 } : {});
      this.context = context;
      if (context.state === "suspended") await context.resume();
      if (generation !== this.generation) return;
      if (!options || this.state !== "starting") return;
      if (context.sampleRate !== 16000) throw new Error("PCM_SAMPLE_RATE_UNSUPPORTED");
      const url = await options.moduleUrl?.() ?? new URL("./tap-worklet.js", window.location.href).href;
      await context.audioWorklet.addModule(url);
      if (generation !== this.generation || this.state !== "starting") return;
      const tap = new AudioWorkletNode(context, "voice-scribe-tap", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
      tap.port.onmessage = ({ data }: MessageEvent<Float32Array | { flushed: boolean }>) => {
        if (generation !== this.generation) return;
        if (data instanceof Float32Array) {
          if (this.state === "recording" || this.state === "stopping") options.onPcm(data);
        } else if (data.flushed) this.flushDone?.();
      };
      this.tap = tap;
    } catch (error) {
      if (generation === this.generation) {
        console.warn("Voice Scribe: PCM tap or level meter unavailable", error);
      }
    } finally {
      if (generation !== this.generation && context && context.state !== "closed") void context.close();
    }
  }

  private connectAudio(stream: MediaStream, options?: TapOptions): void {
    // A late PCM connection would hide the beginning of the MediaRecorder
    // recording. Use the full encoded recording if the worklet lost the race.
    try {
      const context = this.context;
      if (context) {
        const source = context.createMediaStreamSource(stream);
        this.analyser = context.createAnalyser();
        this.analyser.fftSize = 512;
        source.connect(this.analyser);
        if (this.tap && context.state === "running") {
          source.connect(this.tap);
          return;
        }
      }
    } catch (error) {
      console.warn("Voice Scribe: cannot connect audio analysis", error);
    }
    this.tap?.port.close();
    this.tap?.disconnect();
    this.tap = null;
    options?.onUnavailable?.();
  }

  private flushTap(): Promise<void> {
    const tap = this.tap;
    if (!tap) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(finish, 350);
      const recorder = this;
      function finish(): void {
        clearTimeout(timer);
        recorder.flushDone = null;
        resolve();
      }
      this.flushDone = finish;
      tap.port.postMessage("flush");
    });
  }

  private release(): void {
    this.flushDone?.();
    this.tap?.port.close();
    this.tap?.disconnect();
    this.analyser?.disconnect();
    if (this.context && this.context.state !== "closed") void this.context.close();
    this.stream?.getTracks().forEach(track => track.stop());
    this.tap = null;
    this.analyser = null;
    this.context = null;
    this.stream = null;
  }
}
