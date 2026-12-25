'use strict';

// Packed phone speech: up to three 60 ms blocks of 16 kHz mono as IMA ADPCM.
// Header: predictor (int16 LE), step index, block count. Then two samples per
// byte, low half first. See SkydivePack.kt for the sending side.
const BLOCK_BYTES = 480;
const MAX_BLOCKS = 3;
const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80,
  88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
  876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
  5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086,
  29794, 32767];
const SHIFT = [-1, -1, -1, -1, 2, 4, 6, 8];

/** The PCM16 blocks of one packet as base64, or null when it is malformed. */
function unpackVoice(text) {
  if (typeof text !== 'string' || text.length > 2000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const data = Buffer.from(text, 'base64');
  const blocks = data[3];
  if (!(blocks >= 1 && blocks <= MAX_BLOCKS) || data.length !== 4 + blocks * BLOCK_BYTES || data[2] > 88) return null;
  let value = data.readInt16LE(0), index = data[2];
  const pcm = Buffer.alloc(blocks * BLOCK_BYTES * 4);
  for (let i = 0; i < blocks * BLOCK_BYTES * 2; i++) {
    const code = (data[4 + (i >> 1)] >> ((i & 1) * 4)) & 15;
    const step = STEPS[index];
    let delta = step >> 3;
    if (code & 4) delta += step;
    if (code & 2) delta += step >> 1;
    if (code & 1) delta += step >> 2;
    value = Math.max(-32768, Math.min(32767, code & 8 ? value - delta : value + delta));
    index = Math.max(0, Math.min(88, index + SHIFT[code & 7]));
    pcm.writeInt16LE(value, i * 2);
  }
  return Array.from({ length: blocks }, (_, i) => pcm.toString('base64', i * BLOCK_BYTES * 4, (i + 1) * BLOCK_BYTES * 4));
}

module.exports = { unpackVoice };
