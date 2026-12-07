#ifndef RUBE_SHIM_OPENSSL_ERR_H
#define RUBE_SHIM_OPENSSL_ERR_H

unsigned long ERR_get_error(void);
char *ERR_error_string(unsigned long e, char *buf);

#endif
