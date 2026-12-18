import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { WasapiRecorder, capsOnly } from '../src/asr/wasapi';

function fake() {
  const commands: string[] = [];
  const audio: number[] = [];
  const errors: Error[] = [];
  const rec = new WasapiRecorder('one', {
    async captureControl(action) { commands.push(action); },
    async setRecordingDucking(active) { commands.push(active ? 'duck' : 'restore'); },
  }, e => errors.push(e));
  const start = rec.start(undefined, { onPcm(block) { audio.push(...block); } });
  const ready = () => rec.accept({action:'wasapi-ready', capture:'one', openMs:12, startMs:20, firstMs:34});
  const packet = (capture='one') => rec.accept({action:'wasapi-pcm',capture,pcm:'AIAAQAAA'});
  const end = (error?:string) => rec.accept({action:'wasapi-end',capture:'one',cancelled:false,elapsedMs:500,error});
  return {rec,commands,audio,errors,start,ready,packet,end};
}

test('exclusive Caps mode is limited to bare Caps on Windows', () => {
  assert.ok(capsOnly(false,'key:20'));
  assert.ok(!capsOnly(false,'key:ctrl+20'));
  assert.ok(!capsOnly(true,'key:20'));
});

test('PCM is signed, session-scoped and includes the final partial block before close', async () => {
  const t=fake();
  t.ready();
  await t.start;
  t.packet('old');
  t.packet();
  const stop=t.rec.stop();
  assert.deepEqual(t.commands,['duck','stop']);
  t.packet();
  t.end();
  await stop;
  t.packet();
  assert.deepEqual(t.audio,[-1,.5,0,-1,.5,0]);
  assert.deepEqual(t.commands,['duck','stop','restore']);
  assert.equal(t.errors.length,0);
});

test('cancel during startup or tail immediately discards later packets', async () => {
  for(const tail of [false,true]) {
    const t=fake();
    if(tail)t.ready();
    const stop=tail?t.rec.stop():undefined;
    t.rec.cancel();
    t.packet();
    t.end();
    await Promise.all([t.start,stop]);
    assert.deepEqual(t.audio,[]);
    assert.deepEqual(t.commands.slice(-2),['cancel','restore']);
    assert.equal(t.errors.length,0);
  }
});

test('failed capture unblocks startup and restores playback',async()=>{
  const t=fake();
  t.end('device lost');
  await t.start;
  assert.equal(t.errors.length,1);
  assert.deepEqual(t.commands,['duck','restore']);
});
