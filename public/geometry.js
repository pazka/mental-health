/** Image sizes for the model step (pure, tested in test/geometry.test.js). */

/**
 * The largest size Claude reads without resizing (high-resolution tier: long edge 2576 px,
 * 4784 visual tokens of 28x28 px). Same search as the API's own resize.
 */
export function llmSize(width, height, maxEdge = 2576, maxTokens = 4784) {
  const fits = (w, h) =>
    Math.ceil(w / 28) * 28 <= maxEdge && Math.ceil(h / 28) * 28 <= maxEdge && Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens;
  if (fits(width, height)) return [Math.round(width), Math.round(height)];
  if (height > width) {
    const [h, w] = llmSize(height, width, maxEdge, maxTokens);
    return [w, h];
  }
  const aspect = width / height;
  let lo = 1;
  let hi = Math.ceil(width);
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (fits(mid, Math.max(Math.round(mid / aspect), 1))) lo = mid;
    else hi = mid;
  }
  return [lo, Math.max(Math.round(lo / aspect), 1)];
}

/**
 * The most base64 characters one page image may take. The API refuses an image over 5 MB; the
 * server refuses a page over this, and the browser picks a format that stays under it.
 */
export const MAX_PAGE_B64 = 4_500_000;
/** Under this a PNG is kept (sharp for printed forms); over it, scans and photos are sent as JPEG. */
export const PNG_UNTIL_B64 = 1_500_000;
