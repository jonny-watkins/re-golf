import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneAtATime } from '../server/one-at-a-time';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('a background job never runs twice at once, and a call made meanwhile gets one fresh run afterwards', async () => {
  let active = 0,
    most = 0,
    runs = 0;
  const finish: (() => void)[] = [];
  const job = oneAtATime(async () => {
    active++;
    most = Math.max(most, active);
    const run = ++runs;
    await new Promise<void>(resolve => finish.push(resolve));
    active--;
    return run;
  });

  const first = job();
  // Three more calls arrive while the first run is going, as when a slow email run meets the next minute's timer.
  const second = job(),
    third = job(),
    fourth = job();
  await tick();
  assert.equal(runs, 1, 'nothing else starts while a run is going');
  finish.shift()!();
  assert.equal(await first, 1);
  await tick();
  assert.equal(runs, 2, 'the calls made meanwhile share one run, started after the first ended');
  finish.shift()!();
  // That run started after they asked, so it sees whatever they had just changed.
  assert.deepEqual(await Promise.all([second, third, fourth]), [2, 2, 2]);
  assert.equal(most, 1);

  // Idle again: the next call simply runs.
  const later = job();
  await tick();
  finish.shift()!();
  assert.equal(await later, 3);
});

test('a run that fails does not block the next one', async () => {
  let calls = 0;
  const job = oneAtATime(async () => {
    if (++calls === 1) throw new Error('provider unavailable');
    return 'ok';
  });
  await assert.rejects(job(), /provider unavailable/);
  assert.equal(await job(), 'ok');
});
