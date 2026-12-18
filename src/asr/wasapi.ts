import type { Command, ScribeAPI } from '../shared/contracts';
import type { TapOptions } from './recorder';

type Packet = Extract<Command, {action: 'wasapi-ready' | 'wasapi-pcm' | 'wasapi-end'}>;
type Controls = Pick<ScribeAPI, 'captureControl' | 'setRecordingDucking'>;

export function capsOnly(mac: boolean, hotkey: string): boolean {
  return !mac && hotkey === 'key:20';
}

/** The native hook already started this session. The renderer cannot start the hardware. */
export class WasapiRecorder {
  private started = performance.now();
  private pulse?: ReturnType<typeof setInterval>;
  private closed = false;
  private tap?: TapOptions;
  private ready?: () => void;
  private finished?: () => void;
  private meter = new Float32Array(512);
  readonly analyser = { getFloatTimeDomainData: (out: Float32Array) => out.set(this.meter.subarray(0, out.length)) };
  constructor(readonly id: string, private api: Controls, private interrupted: (e: Error) => void) {}
  get durationSec(): number { return (performance.now() - this.started) / 1000; }

  start(_device: string | undefined, tap: TapOptions): Promise<void> {
    this.tap = tap;
    void this.api.setRecordingDucking(true).catch(() => {});
    this.pulse = setInterval(() => this.control('pulse'), 1000);
    return new Promise(resolve => { this.ready = resolve; });
  }

  accept(packet: Packet): void {
    if (this.closed || packet.capture !== this.id) return;
    if (packet.action === 'wasapi-ready') {
      this.ready?.();
      this.ready = undefined;
    } else if (packet.action === 'wasapi-pcm') {
      const bytes = atob(packet.pcm);
      const samples = new Float32Array(bytes.length / 2);
      for (let i = 0; i < samples.length; i++) {
        const n = bytes.charCodeAt(i*2) | (bytes.charCodeAt(i*2+1) << 8);
        samples[i] = ((n << 16) >> 16) / 32768;
      }
      this.meter.fill(0);
      this.meter.set(samples.subarray(-this.meter.length));
      this.tap?.onPcm(samples);
    } else {
      const failed = packet.error || packet.cancelled || !this.finished;
      this.close();
      if (failed) this.interrupted(new Error('Запись WASAPI прервана. Проверьте системный микрофон и доступ к нему в Windows.'));
    }
  }

  private control(action: 'stop' | 'pulse'): void {
    void this.api.captureControl(action, this.id).catch(() => {
      if (!this.closed) this.interrupted(new Error('Потеряна связь с микрофоном.'));
    });
  }

  async stop(): Promise<null> {
    if (!this.closed) {
      const done = new Promise<void>(resolve => { this.finished = resolve; });
      this.control('stop');
      await done;
    }
    return null;
  }

  cancel(): void {
    if (this.closed) return;
    void this.api.captureControl('cancel', this.id).catch(() => {});
    this.close();
  }

  private close(): void {
    this.closed = true;
    clearInterval(this.pulse);
    this.tap = undefined;
    void this.api.setRecordingDucking(false).catch(() => {});
    this.ready?.();
    this.finished?.();
  }
}
