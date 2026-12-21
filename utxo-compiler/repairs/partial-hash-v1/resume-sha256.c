/* LOCAL EXPERIMENTAL REPAIR, NOT OFFICIAL COMPILER SOURCE.
 * Applies only to the pinned v1.0.0 debugger call site; never install over original.
 * SHA256 continuation semantics reference:
 * TuringBitChain/TBCNODE @ 6ddea88c57e9bc9390c1730657ac766b56c4a670
 * src/crypto/sha256.h (block-aligned resume precondition), sha256.cpp,
 * src/script/interpreter.cpp OP_PARTIAL_HASH.
 * Independent scalar implementation; no original compiler source recovered.
 */
typedef unsigned char u8;
typedef unsigned int u32;
typedef unsigned long long u64;
typedef unsigned long usize;

static const u32 round_constants[64] = {
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
};
static u32 ror(u32 x, u32 n) { return (x >> n) | (x << (32-n)); }
static u32 be32(const u8 *p) { return ((u32)p[0]<<24)|((u32)p[1]<<16)|((u32)p[2]<<8)|p[3]; }
static void block(u32 state[8], const u8 bytes[64]) {
  u32 w[64];
  for (u32 i=0;i<16;i++) w[i]=be32(bytes+4*i);
  for (u32 i=16;i<64;i++) {
    u32 x=w[i-15], y=w[i-2];
    w[i]=w[i-16]+(ror(x,7)^ror(x,18)^(x>>3))+w[i-7]+(ror(y,17)^ror(y,19)^(y>>10));
  }
  u32 a=state[0], b=state[1], c=state[2], d=state[3], e=state[4], f=state[5], g=state[6], h=state[7];
  for (u32 i=0;i<64;i++) {
    u32 t=h+(ror(e,6)^ror(e,11)^ror(e,25))+((e&f)^((~e)&g))+round_constants[i]+w[i];
    u32 z=(ror(a,2)^ror(a,13)^ror(a,22))+((a&b)^(a&c)^(b&c));
    h=g;g=f;f=e;e=d+t;d=c;c=b;b=a;a=t+z;
  }
  state[0]+=a;state[1]+=b;state[2]+=c;state[3]+=d;
  state[4]+=e;state[5]+=f;state[6]+=g;state[7]+=h;
}

/* Returns 0 for a non-block-aligned processed count: official precondition absent.
 * Input midstate is eight BE32 words, NOT an already-finalized SHA256 digest.
 * Work memory is fixed size; no allocation, system call, file or network access.
 */
int repair_resume_digest(u8 out[32], const u8 midstate[32], u64 processed,
                         const u8 *suffix, usize size) {
  if ((processed & 63) != 0) return 0;
  u32 state[8];
  for (u32 i=0;i<8;i++) state[i]=be32(midstate+4*i);
  u64 bits=(processed+(u64)size)*8;
  while (size>=64) { block(state,suffix);suffix+=64;size-=64; }
  u8 tail[128];
  for (u32 i=0;i<128;i++) tail[i]=0;
  for (usize i=0;i<size;i++) tail[i]=suffix[i];
  tail[size]=0x80;
  usize padded=size<56?64:128;
  for (u32 i=0;i<8;i++) tail[padded-1-i]=(u8)(bits>>(8*i));
  block(state,tail);
  if (padded==128) block(state,tail+64);
  for (u32 i=0;i<32;i++) out[i]=(u8)(state[i/4]>>(24-8*(i%4)));
  return 1;
}

/* Second independent release discrepancy: op_bin2num's 0x20b8ac..0x20b8d3
 * reads little-endian script numbers as big-endian unsigned integers.
 * Restore signed-magnitude LE for <= 8 bytes, then use the release's existing
 * pushInt/serializeScriptNum to produce the minimal encoding. The simulator's
 * >8-byte limitation is NOT repaired; retain that original behaviour explicitly.
 */
long repair_decode_bin2num(const u8 *begin,const u8 *end) {
  usize n=(usize)(end-begin);u64 value=0;
  if(n>8) { for(usize i=0;i<n;i++)value=(value<<8)|begin[i];return (long)value; }
  for(usize i=0;i<n;i++)value|=(u64)begin[i]<<(8*i);
  if(n && (begin[n-1]&0x80)) {value&=~((u64)0x80<<(8*(n-1)));return -(long)value;}
  return (long)value;
}

#ifndef REPAIR_NATIVE_TEST
/* Confirmed release clone calling convention at 0x20eeec:
 * rdi = output std::vector byte triple; rsi = message begin; rdx = end.
 * The existing helper performs vector allocation/ownership; we only replace bytes.
 * This adapter is release-specific, not a public C++ ABI or a general ELF patch.
 */
typedef struct { u8 *begin, *end, *capacity; } ReleaseVector;
extern void release_sha256_digest(ReleaseVector*, const u8*, const u8*);
void repair_partial_hash(ReleaseVector *out, const u8 *begin, const u8 *end) {
  release_sha256_digest(out,begin,end);
  usize n=(usize)(end-begin);
  if (n<40) return; /* not reachable through the pinned call site */
  u64 processed=0;
  for (u32 i=0;i<8;i++) processed|=(u64)begin[32+i]<<(8*i);
  /* For invalid non-block-aligned metadata, retain original behaviour, NOT a
   * claim of consensus validation. This narrow repair covers valid resume inputs.
   * No hash/condition is bypassed; full node validation is still required.
   */
  repair_resume_digest(out->begin,begin,processed,begin+40,n-40);
}
#endif
