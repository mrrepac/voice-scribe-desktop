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

test('cancelling while ducking is pending restores once and prevents a late start', async t => {
  microphone(t);
  const levels: boolean[] = [];
  let acknowledge!: () => void;
  const pending = new Promise<void>(resolve => { acknowledge = resolve; });
  const recorder = new Recorder(active => {
    levels.push(active);
    return active ? pending : Promise.resolve();
  }, assert.fail);
  const start = recorder.start();
  await Promise.resolve();
  assert.deepEqual(levels, [true]);
  recorder.cancel();
  assert.deepEqual(levels, [true, false]);
  acknowledge();
  await assert.rejects(start, { name: 'AbortError' });
  assert.equal(recorder.state, 'idle');
  assert.deepEqual(levels, [true, false]);
});

test('a microphone start failure restores playback', async t => {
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
