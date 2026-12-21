// MANUAL BEHAVIOURAL RECONSTRUCTION, NOT OFFICIAL SOURCE OR A FIX.
// Derived from the pinned release's x86-64 instructions; see OFFICIAL-COUNTER.md.
// This models byte values, not C++ allocation, exception unwinding or StackElement ABI.
import {createHash} from 'node:crypto';

export const messages = Object.freeze({
  stack: 'OP_PARTIAL_HASH requires at least 3 elements on stack',
  empty: 'OP_PARTIAL_HASH: size mismatch when vchPartHash is empty',
  present: 'OP_PARTIAL_HASH: size mismatch when vchPartHash is present',
  state: 'OP_PARTIAL_HASH: invalid vchPartHash size (must be 0 or 32)',
});

// 0x20ed21..0x20edb2 and 0x20f208: first min(n,8) bytes, unsigned LE.
// No claim that this is the official node's ScriptNum decoding semantics.
export function releaseSize(bytes) {
  let value = 0n;
  for (let i = 0; i < Math.min(bytes.length, 8); i++) value |= BigInt(bytes[i]) << BigInt(8 * i);
  return value;
}

// Stack order: bottom ... suffix, midstate, size ... top; returns raw digest bytes.
export function reconstructedPartialHash(stack) {
  if (stack.length < 3) throw Error(messages.stack); // 0x20ecd6..0x20ece2
  const size = stack.pop();                         // 0x20ecfc
  const midstate = stack.pop();                     // 0x20ed07
  const suffix = stack.pop();                       // 0x20ed1c
  const total = releaseSize(size);
  let message;
  if (midstate.length === 0) {                      // 0x20ee16..0x20ee19
    if (total !== BigInt(suffix.length)) throw Error(messages.empty); // 0x20f0d8
    message = suffix;                              // 0x20f0e9..0x20f0fe
  } else {
    if (midstate.length !== 32) throw Error(messages.state); // 0x20ee25
    if (total < BigInt(suffix.length)) throw Error(messages.present); // 0x20ee2f
    const prefixSize = Buffer.alloc(8);
    prefixSize.writeBigUInt64LE(total - BigInt(suffix.length)); // 0x20ee42; 0x20eead
    message = Buffer.concat([midstate, prefixSize, suffix]); // 0x20ee80..0x20eec9
  }
  // Ordinary fresh SHA256, not a midstate restore (0x20eeec / 0x20f0fe).
  const digest = createHash('sha256').update(message).digest();
  stack.push(digest); // 0x20ef55..0x20ef60
  return digest;
}
