const MASK_64 = (1n << 64n) - 1n;
const KECCAK_ROUNDS = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROTATIONS = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39,
  41, 45, 15, 21, 8, 18, 2, 61, 56, 14,
];

function keccakPermutation(state) {
  for (const roundConstant of KECCAK_ROUNDS) {
    const column = new Array(5);
    for (let x = 0; x < 5; x += 1) column[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    const delta = column.map((_, x) => column[(x + 4) % 5] ^ ((column[(x + 1) % 5] << 1n | column[(x + 1) % 5] >> 63n) & MASK_64));
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 5; x += 1) state[x + 5 * y] ^= delta[x];
    const moved = new Array(25).fill(0n);
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 5; x += 1) {
      const index = x + 5 * y;
      const rotation = KECCAK_ROTATIONS[index];
      const lane = state[index];
      const rotated = rotation === 0 ? lane : ((lane << BigInt(rotation)) | (lane >> BigInt(64 - rotation))) & MASK_64;
      moved[y + 5 * ((2 * x + 3 * y) % 5)] = rotated;
    }
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 5; x += 1) {
      state[x + 5 * y] = moved[x + 5 * y] ^ ((~moved[(x + 1) % 5 + 5 * y]) & moved[(x + 2) % 5 + 5 * y]);
    }
    state[0] ^= roundConstant;
  }
}

export function keccak256Hex(hexBytes) {
  if (typeof hexBytes !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(hexBytes)) throw new Error('input is not even-length hex bytes');
  const input = Buffer.from(hexBytes.slice(2), 'hex');
  const rate = 136;
  const paddedLength = Math.ceil((input.length + 1) / rate) * rate;
  const padded = Buffer.alloc(paddedLength);
  input.copy(padded);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const state = new Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate; i += 1) state[Math.floor(i / 8)] ^= BigInt(padded[offset + i]) << BigInt((i % 8) * 8);
    keccakPermutation(state);
  }
  const digest = Buffer.alloc(32);
  for (let i = 0; i < digest.length; i += 1) digest[i] = Number((state[Math.floor(i / 8)] >> BigInt((i % 8) * 8)) & 0xffn);
  return `0x${digest.toString('hex')}`;
}
