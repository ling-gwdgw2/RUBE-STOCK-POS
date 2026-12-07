#ifndef RUBE_SHIM_OPENSSL_HMAC_H
#define RUBE_SHIM_OPENSSL_HMAC_H

#include <stddef.h>
#include <openssl/evp.h>

typedef struct rube_hmac_ctx_st HMAC_CTX;

HMAC_CTX *HMAC_CTX_new(void);
void HMAC_CTX_free(HMAC_CTX *ctx);
int HMAC_Init_ex(
    HMAC_CTX *ctx,
    const void *key,
    int len,
    const EVP_MD *md,
    ENGINE *impl
);
int HMAC_Update(HMAC_CTX *ctx, const unsigned char *data, size_t len);
int HMAC_Final(HMAC_CTX *ctx, unsigned char *md, unsigned int *len);

#endif
