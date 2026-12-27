#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* The cryptography of a paired remote, on top of mbed TLS: HMAC and HKDF with
 * SHA-256, AES-256-GCM, ECDH on P-256. */

#define SEAL_KEY 32
#define SEAL_MAC 32
#define SEAL_NONCE 12
#define SEAL_TAG 16
#define SEAL_POINT 65

typedef struct {
    const void *p;
    size_t n;
} Part;

void seal_random(void *out, size_t n);
/* As mbed TLS wants it. */
int seal_rng(void *ctx, unsigned char *out, size_t n);
void seal_wipe(void *p, size_t n);
/* In a time that does not tell where they differ. */
bool seal_same(const void *a, const void *b, size_t n);
/* This device's clock, seconds since 1970; 0 if there is none. */
int64_t seal_clock(void);

void seal_sha256(const void *p, size_t n, uint8_t out[32]);
bool seal_hmac(const uint8_t *key, size_t key_len, const Part *parts, int n, uint8_t out[SEAL_MAC]);
bool seal_hkdf(const void *salt, size_t salt_len, const uint8_t *secret, size_t secret_len, const char *info,
               uint8_t *out, size_t n);
bool seal_gcm(const uint8_t key[SEAL_KEY], const uint8_t nonce[SEAL_NONCE], const void *aad, size_t aad_len,
              const uint8_t *in, size_t n, uint8_t *out, uint8_t tag[SEAL_TAG]);
/* False, and out wiped, when it was changed or is somebody else's. */
bool seal_gcm_open(const uint8_t key[SEAL_KEY], const uint8_t nonce[SEAL_NONCE], const void *aad, size_t aad_len,
                   const uint8_t *in, size_t n, const uint8_t tag[SEAL_TAG], uint8_t *out);

typedef struct {
    uint8_t secret[32];
    uint8_t point[SEAL_POINT];
} SealPair;
bool seal_pair_new(SealPair *k);
/* False when theirs is not a point of the curve. */
bool seal_pair_shared(const SealPair *k, const uint8_t theirs[SEAL_POINT], uint8_t out[32]);

/* base64url without padding. Returns the length, or -1 when it does not fit or is none. */
int b64url_encode(const uint8_t *in, size_t n, char *out, size_t cap);
int b64url_decode(const char *in, size_t n, uint8_t *out, size_t cap);
