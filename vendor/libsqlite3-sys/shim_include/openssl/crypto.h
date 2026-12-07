#ifndef RUBE_SHIM_OPENSSL_CRYPTO_H
#define RUBE_SHIM_OPENSSL_CRYPTO_H

#define OPENSSL_VERSION_NUMBER 0x1010100fL
#define OPENSSL_VERSION 0

const char *OpenSSL_version(int type);

#endif
