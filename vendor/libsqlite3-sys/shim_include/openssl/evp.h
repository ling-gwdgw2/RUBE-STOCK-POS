#ifndef RUBE_SHIM_OPENSSL_EVP_H
#define RUBE_SHIM_OPENSSL_EVP_H

typedef struct rube_evp_md_st EVP_MD;
typedef struct rube_evp_cipher_st EVP_CIPHER;
typedef struct rube_evp_cipher_ctx_st EVP_CIPHER_CTX;
typedef struct rube_engine_st ENGINE;

const EVP_MD *EVP_sha1(void);
const EVP_MD *EVP_sha256(void);
const EVP_MD *EVP_sha512(void);
int EVP_MD_size(const EVP_MD *md);

const EVP_CIPHER *EVP_aes_256_cbc(void);
int EVP_CIPHER_nid(const EVP_CIPHER *cipher);
int EVP_CIPHER_key_length(const EVP_CIPHER *cipher);
int EVP_CIPHER_iv_length(const EVP_CIPHER *cipher);
int EVP_CIPHER_block_size(const EVP_CIPHER *cipher);

EVP_CIPHER_CTX *EVP_CIPHER_CTX_new(void);
void EVP_CIPHER_CTX_free(EVP_CIPHER_CTX *c);
int EVP_CIPHER_CTX_set_padding(EVP_CIPHER_CTX *c, int pad);
int EVP_CipherInit_ex(
    EVP_CIPHER_CTX *ctx,
    const EVP_CIPHER *cipher,
    ENGINE *impl,
    const unsigned char *key,
    const unsigned char *iv,
    int enc
);
int EVP_CipherUpdate(
    EVP_CIPHER_CTX *ctx,
    unsigned char *out,
    int *outl,
    const unsigned char *in,
    int inl
);
int EVP_CipherFinal_ex(
    EVP_CIPHER_CTX *ctx,
    unsigned char *out,
    int *outl
);

int PKCS5_PBKDF2_HMAC(
    const char *pass,
    int passlen,
    const unsigned char *salt,
    int saltlen,
    int iter,
    const EVP_MD *digest,
    int keylen,
    unsigned char *out
);

#endif
