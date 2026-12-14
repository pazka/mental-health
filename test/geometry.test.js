import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_PAGE_B64, PNG_UNTIL_B64, llmSize } from "../dist/geometry.js";

const tokens = (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28);

test("llmSize: small images are kept as they are", () => {
  assert.deepEqual(llmSize(1000, 1000), [1000, 1000]);
  assert.deepEqual(llmSize(800.4, 600.2), [800, 600]);
});

test("llmSize: the largest size that fits, aspect kept, portrait and landscape alike", () => {
  for (const [w, h] of [[595 * 4, 842 * 4], [842 * 4, 595 * 4], [612 * 4, 792 * 4], [10000, 1000], [1000, 10000], [3000, 3000]]) {
    const [tw, th] = llmSize(w, h);
    assert.ok(Math.ceil(tw / 28) * 28 <= 2576 && Math.ceil(th / 28) * 28 <= 2576, `${w}x${h}: edge`);
    assert.ok(tokens(tw, th) <= 4784, `${w}x${h}: tokens`);
    assert.ok(Math.abs(tw / th - w / h) < 0.01 * (w / h), `${w}x${h}: aspect`);
    // one pixel wider would not fit any more (the largest one)
    const wider = w >= h ? [tw + 1, Math.round((tw + 1) / (w / h))] : [Math.round((th + 1) * (w / h)), th + 1];
    const fits = Math.ceil(wider[0] / 28) * 28 <= 2576 && Math.ceil(wider[1] / 28) * 28 <= 2576 && tokens(...wider) <= 4784;
    assert.equal(fits, false, `${w}x${h}: not the largest`);
  }
});

test("page image limits stay under the API's 5 MB per image", () => {
  assert.ok(MAX_PAGE_B64 < 5 * 1024 * 1024);
  assert.ok(PNG_UNTIL_B64 < MAX_PAGE_B64);
});
