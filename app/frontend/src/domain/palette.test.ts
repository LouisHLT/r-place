import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PALETTE_COLORS, isHexColor, pushRecentColor } from './palette.js';

test('the palette has 16 valid colours', () => {
  assert.equal(PALETTE_COLORS.length, 16);
  assert.ok(PALETTE_COLORS.every(isHexColor));
});

test('recent colours: most recent first, no duplicate whatever the case, capped', () => {
  let recent: string[] = [];
  recent = pushRecentColor(recent, '#FF0000');
  recent = pushRecentColor(recent, '#00ff00');
  recent = pushRecentColor(recent, '#ff0000');
  assert.deepEqual(recent, ['#ff0000', '#00ff00']);

  for (let i = 0; i < 10; i++) recent = pushRecentColor(recent, `#00000${i}`, 6);
  assert.equal(recent.length, 6);
});
