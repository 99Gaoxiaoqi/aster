/**
 * @kind regression
 *
 * The CPU notice's list arithmetic: add on alarm, remove on recovery, drop when the tab is gone.
 *
 * The failure these tests exist for is a notice that outlives its subject - a banner naming a tab that was closed
 * ten minutes ago, which the person cannot act on and learns to ignore. The second is a banner that flickers: main
 * sends `alarming: []` on every calm sample, and an empty list must be a no-op rather than a clear.
 *
 * Not covered: the polling in main (`aster:cpu:watch`) and drawing the bar.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { applyCpuPayload, cpuBannerText, cpuPayloadOf, pruneCpuAlerts } from '../src/renderer/src/cpu-alert';

const labels = (map: Record<string, string>) => (id: string) => map[id];

test('a cpu event is recognised and other shell events are not', () => {
  const payload = cpuPayloadOf({ type: 'event', event: { app: 'cpu', alarming: ['3'], recovered: [] } });
  assert.deepEqual(payload, { alarming: ['3'], recovered: [] });
  // The same shape under a different app belongs to another feature.
  assert.equal(cpuPayloadOf({ type: 'event', event: { app: 'agent', alarming: ['3'] } }), undefined);
  assert.equal(cpuPayloadOf({ type: 'tabs', tabs: [] }), undefined);
  assert.equal(cpuPayloadOf(null), undefined);
  // Non-string ids are dropped rather than stringified into a broken lookup.
  assert.deepEqual(cpuPayloadOf({ type: 'event', event: { app: 'cpu', alarming: [3, '4'] } }), {
    alarming: ['4'],
    recovered: []
  });
});

test('an alarm adds the tab once, and repeating it does not duplicate', () => {
  const first = applyCpuPayload([], { alarming: ['3'], recovered: [] }, labels({ '3': '示例站点' }));
  assert.deepEqual(first, [{ id: '3', label: '示例站点', seconds: 0 }]);
  const again = applyCpuPayload(first, { alarming: ['3'], recovered: [] }, labels({ '3': '示例站点' }));
  assert.equal(again.length, 1);
});

test('recovery removes the alarm, and an empty payload does not clear the list', () => {
  const one = applyCpuPayload([], { alarming: ['3'], recovered: [] }, labels({ '3': 'a' }));
  const cleared = applyCpuPayload(one, { alarming: [], recovered: ['3'] }, labels({ '3': 'a' }));
  assert.deepEqual(cleared, []);
  // An evaluation with nothing to say must be a no-op, or the notice flickers every five seconds.
  const stillThere = applyCpuPayload(one, { alarming: [], recovered: [] }, labels({ '3': 'a' }));
  assert.deepEqual(stillThere, one);
});

test('an alarm for a tab that no longer exists is not shown', () => {
  // Main can report a tab whose id the tab strip no longer knows: it was closed between the sample and the event.
  const alerts = applyCpuPayload([], { alarming: ['99'], recovered: [] }, labels({}));
  assert.deepEqual(alerts, []);
});

test('closing a tab removes its notice even without a recovery event', () => {
  const alerts = applyCpuPayload([], { alarming: ['3', '4'], recovered: [] }, labels({ '3': 'a', '4': 'b' }));
  const pruned = pruneCpuAlerts(alerts, (id) => id === '4');
  assert.deepEqual(
    pruned.map((alert) => alert.id),
    ['4']
  );
  // Nothing changed means the same array comes back, so no re-render is caused by a no-op update.
  assert.equal(pruneCpuAlerts(pruned, () => true), pruned);
});

test('the bar names a tab, and says how many others are hot', () => {
  assert.equal(cpuBannerText([]), '');
  const one = applyCpuPayload([], { alarming: ['3'], recovered: [] }, labels({ '3': '示例站点' }));
  assert.equal(cpuBannerText(one), '示例站点');
  const two = applyCpuPayload(one, { alarming: ['4'], recovered: [] }, labels({ '3': '示例站点', '4': 'b' }));
  assert.equal(cpuBannerText(two), '示例站点（另有 1 个标签）');
});
