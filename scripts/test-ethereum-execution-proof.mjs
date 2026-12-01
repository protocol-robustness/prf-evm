import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256Hex } from './ethereum-keccak.mjs';
import { computeEthereumHeaderHash, computeEthereumTransactionHash, computeReceiptsTrieRoot, computeTransactionsTrieRoot, encodeEthereumTransaction, encodeRlp, verifyEthereumBlockHeader } from './ethereum-execution-proof.mjs';

const word = (hex) => `0x${hex.repeat(64 / hex.length)}`;

test('RLP encoding and empty receipts trie match Ethereum canonical roots', () => {
  assert.equal(keccak256Hex('0x'), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(encodeRlp(Buffer.from('dog')).toString('hex'), '83646f67');
  assert.equal(encodeRlp([Buffer.from('cat'), Buffer.from('dog')]).toString('hex'), 'c88363617483646f67');
  assert.equal(computeReceiptsTrieRoot([]), '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421');
});

test('receipt trie root binds receipt status, logs, and typed receipt envelopes', () => {
  const receipt = {
    status: '0x1', type: '0x0', cumulativeGasUsed: '0x5208', logsBloom: `0x${'00'.repeat(256)}`,
    logs: [{ address: `0x${'11'.repeat(20)}`, topics: [word('22')], data: '0x1234' }],
  };
  const legacyRoot = computeReceiptsTrieRoot([receipt]);
  assert.match(legacyRoot, /^0x[0-9a-f]{64}$/);
  assert.notEqual(computeReceiptsTrieRoot([{ ...receipt, status: '0x0' }]), legacyRoot);
  assert.notEqual(computeReceiptsTrieRoot([{ ...receipt, type: '0x2' }]), legacyRoot);
  assert.notEqual(computeReceiptsTrieRoot([{ ...receipt, logs: [] }]), legacyRoot);
  assert.throws(() => computeReceiptsTrieRoot([{ ...receipt, logsBloom: '0x00' }]), /must be 256 bytes/);
});

test('legacy and typed transaction encodings reproduce deterministic transaction roots', () => {
  const common = {
    chainId: '0x14a34', nonce: '0x0', gas: '0x5208', to: `0x${'11'.repeat(20)}`,
    value: '0x0', input: '0x1234', accessList: [], yParity: '0x1', r: '0x1', s: '0x2',
    maxPriorityFeePerGas: '0x2', maxFeePerGas: '0x3',
  };
  const typedTransactions = [
    { ...common, type: '0x1', gasPrice: '0x3' },
    { ...common, type: '0x2' },
    { ...common, type: '0x3', maxFeePerBlobGas: '0x4', blobVersionedHashes: [word('22')] },
    { ...common, type: '0x4', authorizationList: [{ chainId: '0x14a34', address: `0x${'33'.repeat(20)}`, nonce: '0x1', yParity: '0x0', r: '0x4', s: '0x5' }] },
  ];
  for (const transaction of typedTransactions) {
    const encoded = encodeEthereumTransaction(transaction);
    assert.equal(encoded[0], Number(BigInt(transaction.type)));
    assert.match(computeEthereumTransactionHash(transaction), /^0x[0-9a-f]{64}$/);
  }
  const root = computeTransactionsTrieRoot(typedTransactions);
  assert.match(root, /^0x[0-9a-f]{64}$/);
  assert.notEqual(computeTransactionsTrieRoot(typedTransactions.slice(1)), root);
  assert.throws(() => encodeEthereumTransaction({ ...common, type: '0x5' }), /unsupported transaction type/);
});

test('header hash binds the canonical header fields and validates fork-field groups', () => {
  const header = {
    parentHash: word('01'), sha3Uncles: word('02'), miner: `0x${'03'.repeat(20)}`,
    stateRoot: word('04'), transactionsRoot: word('05'), receiptsRoot: word('06'),
    logsBloom: `0x${'00'.repeat(256)}`, difficulty: '0x0', number: '0x1',
    gasLimit: '0x1c9c380', gasUsed: '0x0', timestamp: '0x1', extraData: '0x',
    mixHash: word('07'), nonce: `0x${'00'.repeat(8)}`, baseFeePerGas: '0x7',
  };
  header.hash = computeEthereumHeaderHash(header);
  assert.equal(verifyEthereumBlockHeader(header).blockHash, header.hash);
  assert.throws(() => verifyEthereumBlockHeader({ ...header, gasUsed: '0x1' }), /does not match/);
  assert.throws(() => computeEthereumHeaderHash({ ...header, blobGasUsed: '0x1' }), /must appear together/);
  assert.throws(() => computeEthereumHeaderHash({ ...header, withdrawalsRoot: word('08'), baseFeePerGas: undefined }), /requires baseFeePerGas/);
  assert.throws(() => computeEthereumHeaderHash({ ...header, blobGasUsed: '0x1', excessBlobGas: '0x1', withdrawalsRoot: undefined }), /require withdrawalsRoot/);
  assert.throws(() => computeEthereumHeaderHash({ ...header, prevRandao: word('09') }), /aliases disagree/);
});
