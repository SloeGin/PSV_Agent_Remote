#pragma once

#include <mbedtls/x509_crt.h>
#include <stdbool.h>
#include <stdint.h>

/* A certificate's dates against the clock of the paired computer: a handheld's own may be years off. */
typedef struct {
    int64_t now; /* seconds since 1970 */
    int64_t own; /* by the own clock: it may have been set right since they last spoke */
} TlsCheck;
/* For mbedtls_ssl_conf_verify and mbedtls_x509_crt_verify; ctx is a TlsCheck. */
int tls_check(void *ctx, mbedtls_x509_crt *crt, int depth, uint32_t *flags);
/* Nothing is wrong but the dates. */
bool tls_only_dates(uint32_t flags);
/* Whether this certificate's key is the one a code named (SHA-256 of its SPKI). */
bool tls_pinned(const mbedtls_x509_crt *crt, const uint8_t pin[32]);
