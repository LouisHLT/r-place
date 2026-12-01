import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CanvasRenderer } from './canvas-renderer.js';
import { createDefaultViewport } from '../domain/viewport.js';

function createMockCanvas(): HTMLCanvasElement {
  const mockCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
  };

  return {
    width: 800,
    height: 600,
    getContext: () => mockCtx,
  } as unknown as HTMLCanvasElement;
}

test('CanvasRenderer stores and retrieves pixel metadata', () => {
  const canvas = createMockCanvas();
  const renderer = new CanvasRenderer(canvas);

  assert.equal(renderer.getPixel(50, 50), undefined);

  renderer.setPixel(50, 50, '#ff0000', 'Alice', 1000);
  const pixel = renderer.getPixel(50, 50);
  assert.ok(pixel);
  assert.equal(pixel.color, '#ff0000');
  assert.equal(pixel.author, 'Alice');
  assert.equal(pixel.timestamp, 1000);
});

test('CanvasRenderer tracks selected pixel for inspection highlight', () => {
  const canvas = createMockCanvas();
  const renderer = new CanvasRenderer(canvas);

  assert.equal(renderer.getSelectedPixel(), null);

  renderer.setSelectedPixel({ x: 123, y: 456 });
  assert.deepEqual(renderer.getSelectedPixel(), { x: 123, y: 456 });

  renderer.setSelectedPixel(null);
  assert.equal(renderer.getSelectedPixel(), null);
});

test('CanvasRenderer applies batch of drawn pixels', () => {
  const canvas = createMockCanvas();
  const renderer = new CanvasRenderer(canvas);

  renderer.applyBatch(
    [
      { x: 1, y: 1, color: '#00ff00' },
      { x: 1, y: 2, color: '#0000ff' },
    ],
    'Bob'
  );

  assert.equal(renderer.getPixel(1, 1)?.author, 'Bob');
  assert.equal(renderer.getPixel(1, 1)?.color, '#00ff00');
  assert.equal(renderer.getPixel(1, 2)?.color, '#0000ff');
});

test('CanvasRenderer renders without error across viewport', () => {
  const canvas = createMockCanvas();
  const renderer = new CanvasRenderer(canvas);
  const viewport = createDefaultViewport(800, 600);

  renderer.setPixel(5000, 5000, '#ff0000');
  renderer.setSelectedPixel({ x: 5000, y: 5000 });

  assert.doesNotThrow(() => {
    renderer.render(viewport);
  });
});

test('CanvasRenderer clearAll removes all pixels and selections', () => {
  const canvas = createMockCanvas();
  const renderer = new CanvasRenderer(canvas);

  renderer.setPixel(10, 10, '#ffffff', 'Alice');
  renderer.setSelectedPixel({ x: 10, y: 10 });
  assert.ok(renderer.getPixel(10, 10));
  assert.ok(renderer.getSelectedPixel());

  renderer.clearAll();
  assert.equal(renderer.getPixel(10, 10), undefined);
  assert.equal(renderer.getSelectedPixel(), null);
});

test('CanvasRenderer manages grid lines toggle state', () => {
  const canvas = createMockCanvas();
  const renderer = new CanvasRenderer(canvas);

  assert.equal(renderer.isGridLinesEnabled(), true);
  renderer.setShowGridLines(false);
  assert.equal(renderer.isGridLinesEnabled(), false);
  renderer.setShowGridLines(true);
  assert.equal(renderer.isGridLinesEnabled(), true);
});

test('a pending pixel shows until a snapshot carries the same colour', () => {
  const renderer = new CanvasRenderer(createMockCanvas());
  renderer.addPending([{ x: 70, y: 70, color: '#ff0000' }], 'me', 1000, 20_000);
  assert.equal(renderer.getPixel(70, 70)?.pending, true);
  assert.equal(renderer.getPendingCount(), 1);

  // A snapshot of the chunk without the pixel (not processed yet): still pending.
  renderer.replaceChunk(1, 1, []);
  assert.equal(renderer.getPendingCount(), 1);

  // The snapshot carrying it confirms it.
  renderer.replaceChunk(1, 1, [{ lx: 6, ly: 6, color: '#FF0000', author: 'me', timestamp: 1001 }]);
  assert.equal(renderer.getPendingCount(), 0);
  assert.equal(renderer.getPixel(70, 70)?.pending, undefined);
  assert.equal(renderer.getPixel(70, 70)?.color, '#FF0000');
});

test('a pending pixel never confirmed expires and disappears', () => {
  const renderer = new CanvasRenderer(createMockCanvas());
  renderer.replaceChunk(0, 0, []);
  renderer.addPending([{ x: 1, y: 1, color: '#00ff00' }, { x: 2, y: 1, color: '#00ff00' }], 'me', 1000, 5000);

  assert.equal(renderer.expirePending(5999), 0);
  assert.equal(renderer.expirePending(6000), 2);
  assert.equal(renderer.getPixel(1, 1), undefined);
  assert.equal(renderer.getPixelColor(1, 1), '#ffffff');
});

test('a pending pixel of a chunk no longer listened to is removed but not counted as refused', () => {
  const renderer = new CanvasRenderer(createMockCanvas());
  renderer.addPending([{ x: 1, y: 1, color: '#00ff00' }], 'me', 0, 1000);
  assert.equal(renderer.expirePending(1000, () => false), 0);
  assert.equal(renderer.getPendingCount(), 0);
});

test('a batch refused by the API is dropped at once', () => {
  const renderer = new CanvasRenderer(createMockCanvas());
  const batch = [{ x: 3, y: 3, color: '#0000ff' }];
  renderer.addPending(batch, 'me');
  renderer.dropPending(batch);
  assert.equal(renderer.getPendingCount(), 0);
});

test('chunks are loaded only once their snapshot arrived; reset forgets them', () => {
  const renderer = new CanvasRenderer(createMockCanvas());
  assert.equal(renderer.isChunkLoaded(2, 3), false);
  renderer.replaceChunk(2, 3, []);
  assert.equal(renderer.isChunkLoaded(2, 3), true);

  renderer.clearAll(); // admin clear: still loaded, now empty
  assert.equal(renderer.isChunkLoaded(2, 3), true);

  renderer.reset(); // sign-out: nothing can be read any more
  assert.equal(renderer.isChunkLoaded(2, 3), false);
});

test('CanvasRenderer getPixelColor returns painted color or blank canvas white (#ffffff)', () => {
  const canvas = createMockCanvas();
  const renderer = new CanvasRenderer(canvas);

  assert.equal(renderer.getPixelColor(100, 200), '#ffffff');
  renderer.setPixel(100, 200, '#3b82f6');
  assert.equal(renderer.getPixelColor(100, 200), '#3b82f6');
});


