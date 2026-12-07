#ifndef RUBE_SHIM_OPENSSL_RAND_H
#define RUBE_SHIM_OPENSSL_RAND_H

int RAND_bytes(unsigned char *buf, int num);

static inline void RAND_add(const void *buf, int num, double randomness) {
    (void)buf;
    (void)num;
    (void)randomness;
}

#endif
