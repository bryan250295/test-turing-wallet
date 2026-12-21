/* Synthetic native tests only; not a replacement Compiler or debugger. */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
extern int repair_resume_digest(unsigned char*,const unsigned char*,unsigned long long,const unsigned char*,unsigned long);
extern long repair_decode_bin2num(const unsigned char*,const unsigned char*);
static int unhex(const char *s,unsigned char *out) {
  if (!strcmp(s,"-")) return 0;
  size_t n=strlen(s);if(n%2)return -1;
  for(size_t i=0;i<n;i+=2){unsigned v;if(sscanf(s+i,"%2x",&v)!=1)return -1;out[i/2]=(unsigned char)v;}
  return (int)n/2;
}
int main(int argc,char **argv) {
  if(argc==2&&!strcmp(argv[1],"--bin2num")) {
    char hex[129];unsigned char bytes[64];
    while(scanf("%128s",hex)==1){int n=unhex(hex,bytes);if(n<0)return 4;printf("%ld\n",repair_decode_bin2num(bytes,bytes+n));}
    return 0;
  }
  char mid[65], hex[8193]; unsigned long long processed;
  while(scanf("%64s %llu %8192s",mid,&processed,hex)==3) {
    unsigned char state[32],suffix[4096],out[32];
    if(unhex(mid,state)!=32)return 2;
    int size=unhex(hex,suffix);if(size<0)return 3;
    if(!repair_resume_digest(out,state,processed,suffix,(unsigned long)size)){puts("INVALID");continue;}
    for(int i=0;i<32;i++)printf("%02x",out[i]);putchar('\n');
  }
  return 0;
}
