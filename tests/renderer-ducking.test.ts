import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import { Recorder } from '../src/asr/recorder';

function install(t: TestContext, target: object, key: string, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  });
}

function microphone(t: TestContext) {
  const track = Object.assign(new EventTarget(), { enabled: true, stop() {} });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  install(t, navigator, 'mediaDevices', { getUserMedia: async () => stream });
  return track;
}

class ImmediateRecorder {
  static isTypeSupported() { return true; }
  state = 'inactive';
  onstop = () => {};
  ondataavailable = (_event: {data: Blob}) => {};
  start() { this.state = 'recording'; this.ondataavailable({data: new Blob(['first words'])}); }
  stop() { this.state = 'inactive'; this.onstop(); }
}

test('recording starts before ducking acknowledgement and cancellation restores once', async t => {
  install(t, globalThis, 'MediaRecorder', ImmediateRecorder);
  t.mock.method(console, 'warn', () => {});
  microphone(t);
  const levels: boolean[] = [];
  let acknowledge!: () => void;
  const pending = new Promise<void>(resolve => { acknowledge = resolve; });
  const recorder = new Recorder(active => {
    levels.push(active);
    return active ? pending : Promise.resolve();
  }, assert.fail);
  await recorder.start();
  assert.equal(recorder.state, 'recording');
  assert.deepEqual(levels, [true]);
  recorder.cancel();
  assert.deepEqual(levels, [true, false]);
  acknowledge();
  await pending;
  assert.equal(recorder.state, 'idle');
  assert.deepEqual(levels, [true, false]);
});

test('a microphone start failure restores playback', async t => {
  t.mock.method(console, 'warn', () => {});
  microphone(t);
  class UnavailableRecorder {
    static isTypeSupported() { return true; }
    constructor() { throw new Error('device lost'); }
  }
  install(t, globalThis, 'MediaRecorder', UnavailableRecorder);
  const levels: boolean[] = [];
  const recorder = new Recorder(async active => { levels.push(active); }, assert.fail);
  await assert.rejects(recorder.start(), /device lost/);
  assert.deepEqual(levels, [true, false]);
});

test('stop closes input and requests normal playback before recorder finalization', async t => {
  const track = microphone(t);
  let finish!: () => void;
  class MediaRecorderStub {
    static isTypeSupported() { return true; }
    state = 'inactive';
    onstop = () => {};
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; finish = () => this.onstop(); }
  }
  install(t, globalThis, 'MediaRecorder', MediaRecorderStub);
  // Exercise the existing fallback when the optional Web Audio meter is unavailable.
  t.mock.method(console, 'warn', () => {});
  const levels: boolean[] = [];
  const recorder = new Recorder(async active => {
    if (!active) assert.equal(track.enabled, false);
    levels.push(active);
  }, assert.fail);
  await recorder.start();
  assert.equal(recorder.state, 'recording');
  const stopped = recorder.stop();
  assert.deepEqual(levels, [true, false]);
  await Promise.resolve();
  finish();
  assert.equal(await stopped, null);
  recorder.cancel();
  assert.deepEqual(levels, [true, false]);
});

test('slow worklet preserves the complete recording and never connects late', async t => {
  microphone(t);
  install(t, globalThis, 'MediaRecorder', ImmediateRecorder);
  let ready!: () => void;
  const pending = new Promise<void>(resolve => { ready = resolve; });
  let taps = 0;
  install(t, globalThis, 'AudioWorkletNode', class { constructor() { taps++; } });
  install(t, globalThis, 'AudioContext', class {
    state = 'running';
    sampleRate = 16000;
    audioWorklet = { addModule: () => pending };
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return { disconnect() {} }; }
    close() { this.state = 'closed'; }
  });
  let fallback = false;
  const recorder = new Recorder(async () => {}, assert.fail);
  await recorder.start(undefined, {
    moduleUrl: async () => 'tap.js', onPcm: () => assert.fail(), onUnavailable: () => { fallback = true; },
  });
  assert.equal(fallback, true);
  ready();
  await pending;
  assert.equal(taps, 0);
  assert.equal(await (await recorder.stop())?.blob.text(), 'first words');
});

test('cancellation during microphone opening releases the late stream', async t => {
  let open!: (stream: object) => void;
  const pending = new Promise<object>(resolve => { open = resolve; });
  install(t, navigator, 'mediaDevices', { getUserMedia: () => pending });
  t.mock.method(console, 'warn', () => {});
  const recorder = new Recorder(async () => assert.fail(), assert.fail);
  const start = recorder.start();
  recorder.cancel();
  let stopped = false;
  open({getTracks: () => [{stop() { stopped = true; }}]});
  await assert.rejects(start, {name: 'AbortError'});
  assert.equal(stopped, true);
});
