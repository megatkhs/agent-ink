import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clientPointToViewBox,
  computeWheelZoomFactor,
  elementRectToViewBoxBBox,
} from '../src/shared/viewport-math.ts';

test('clientPointToViewBox maps accurately at 1x, zoomed out, zoomed in with pan, and non-zero origin', () => {
  const vb = { x: 0, y: 0, width: 960, height: 540 };

  // 1x without offset
  assert.deepEqual(
    clientPointToViewBox(480, 270, { left: 0, top: 0, width: 960, height: 540 }, vb),
    { x: 480, y: 270 },
  );

  // 0.4x zoomed out + panned
  const outRect = { left: 120, top: 80, width: 960 * 0.4, height: 540 * 0.4 };
  const outPt = clientPointToViewBox(120 + 240 * 0.4, 80 + 135 * 0.4, outRect, vb);
  assert.ok(outPt);
  assert.ok(Math.abs(outPt.x - 240) <= 0.1);
  assert.ok(Math.abs(outPt.y - 135) <= 0.1);

  // 3.5x zoomed in + negative pan offset + non-zero viewBox origin
  const nonZeroVb = { x: 100, y: 50, width: 800, height: 400 };
  const inRect = { left: -450, top: -220, width: 800 * 3.5, height: 400 * 3.5 };
  const targetClientX = inRect.left + 320 * 3.5;
  const targetClientY = inRect.top + 180 * 3.5;
  const inPt = clientPointToViewBox(targetClientX, targetClientY, inRect, nonZeroVb);
  assert.ok(inPt);
  assert.ok(Math.abs(inPt.x - 420) <= 0.1);
  assert.ok(Math.abs(inPt.y - 230) <= 0.1);

  // Degenerate rect returns null
  assert.equal(clientPointToViewBox(10, 10, { left: 0, top: 0, width: 0, height: 100 }, vb), null);
});

test('elementRectToViewBoxBBox recovers viewBox bbox after pan and zoom', () => {
  const vb = { x: 0, y: 0, width: 960, height: 540 };
  const scale = 2.25;
  const rootRect = { left: -180, top: -90, width: 960 * scale, height: 540 * scale };
  const elRect = {
    left: rootRect.left + 200 * scale,
    top: rootRect.top + 110 * scale,
    width: 300 * scale,
    height: 120 * scale,
  };

  const bbox = elementRectToViewBoxBBox(elRect, rootRect, vb);
  assert.ok(bbox);
  assert.ok(Math.abs(bbox.x - 200) <= 0.01);
  assert.ok(Math.abs(bbox.y - 110) <= 0.01);
  assert.ok(Math.abs(bbox.width - 300) <= 0.01);
  assert.ok(Math.abs(bbox.height - 120) <= 0.01);

  assert.equal(
    elementRectToViewBoxBBox({ left: 0, top: 0, width: 0, height: 0 }, rootRect, vb),
    null,
  );
});

test('computeWheelZoomFactor zooms in/out smoothly and clamps extreme deltas', () => {
  assert.ok(computeWheelZoomFactor(-100, false) > 1);
  assert.ok(computeWheelZoomFactor(100, false) < 1);
  assert.ok(computeWheelZoomFactor(-10, true) > computeWheelZoomFactor(-10, false));
  assert.equal(computeWheelZoomFactor(-10000, true), 1.35);
  assert.equal(computeWheelZoomFactor(10000, true), 0.75);
});
