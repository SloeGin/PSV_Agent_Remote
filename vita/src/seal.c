#include "seal.h"

#include <mbedtls/constant_time.h>
#include <mbedtls/ecdh.h>
#include <mbedtls/ecp.h>
#include <mbedtls/gcm.h>
#include <mbedtls/hkdf.h>
#include <mbedtls/md.h>
#include <mbedtls/platform_util.h>
#include <mbedtls/sha256.h>
#include <stdlib.h>
#include <string.h>

#ifdef __vita__
#include <psp2/kernel/processmgr.h>
#include <psp2/kernel/rng.h>
#include <psp2/rtc.h>
#else
#include <stdio.h>
#include <time.h>
#endif

void seal_random(void *out, size_t n) {
#ifdef __vita__
    uint8_t *p = out;
    while (n) { /* the system gives at most 64 bytes at a time */
        size_t k = n < 64 ? n : 64;
        if (sceKernelGetRandomNumber(p, (SceSize)k) < 0) sceKernelExitProcess(1); /* never go on with guessable keys */
        p += k;
        n -= k;
    }
#else
    FILE *f = fopen("/dev/urandom", "rb");
    if (!f || fread(out, 1, n, f) != n) abort();
    fclose(f);
#endif
}

int seal_rng(void *ctx, unsigned char *out, size_t n) {
    (void)ctx;
    seal_random(out, n);
    return 0;
}

void seal_wipe(void *p, size_t n) { mbedtls_platform_zeroize(p, n); }
bool seal_same(const void *a, const void *b, size_t n) { return mbedtls_ct_memcmp(a, b, n) == 0; }

int64_t seal_clock(void) {
#ifdef __vita__
    SceRtcTick tick; /* UTC, µs since 0001-01-01 */
    if (sceRtcGetCurrentTick(&tick) < 0) return 0;
    int64_t s = (int64_t)(tick.tick / 1000000) - 62135596800LL;
    return s > 0 ? s : 0;
#else
    return (int64_t)time(NULL);
#endif
}

void seal_sha256(const void *p, size_t n, uint8_t out[32]) { mbedtls_sha256(p, n, out, 0); }

bool seal_hmac(const uint8_t *key, size_t key_len, const Part *parts, int n, uint8_t out[SEAL_MAC]) {
    mbedtls_md_context_t c;
    mbedtls_md_init(&c);
    bool ok = !mbedtls_md_setup(&c, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1) &&
              !mbedtls_md_hmac_starts(&c, key, key_len);
    for (int i = 0; ok && i < n; i++) ok = !mbedtls_md_hmac_update(&c, parts[i].p, parts[i].n);
    ok = ok && !mbedtls_md_hmac_finish(&c, out);
    mbedtls_md_free(&c);
    return ok;
}

bool seal_hkdf(const void *salt, size_t salt_len, const uint8_t *secret, size_t secret_len, const char *info,
               uint8_t *out, size_t n) {
    return !mbedtls_hkdf(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), salt, salt_len, secret, secret_len,
                         (const unsigned char *)info, strlen(info), out, n);
}

bool seal_gcm(const uint8_t key[SEAL_KEY], const uint8_t nonce[SEAL_NONCE], const void *aad, size_t aad_len,
              const uint8_t *in, size_t n, uint8_t *out, uint8_t tag[SEAL_TAG]) {
    mbedtls_gcm_context c;
    mbedtls_gcm_init(&c);
    bool ok = !mbedtls_gcm_setkey(&c, MBEDTLS_CIPHER_ID_AES, key, SEAL_KEY * 8) &&
              !mbedtls_gcm_crypt_and_tag(&c, MBEDTLS_GCM_ENCRYPT, n, nonce, SEAL_NONCE, aad, aad_len, in, out,
                                         SEAL_TAG, tag);
    mbedtls_gcm_free(&c);
    return ok;
}

bool seal_gcm_open(const uint8_t key[SEAL_KEY], const uint8_t nonce[SEAL_NONCE], const void *aad, size_t aad_len,
                   const uint8_t *in, size_t n, const uint8_t tag[SEAL_TAG], uint8_t *out) {
    mbedtls_gcm_context c;
    mbedtls_gcm_init(&c);
    bool ok = !mbedtls_gcm_setkey(&c, MBEDTLS_CIPHER_ID_AES, key, SEAL_KEY * 8) &&
              !mbedtls_gcm_auth_decrypt(&c, n, nonce, SEAL_NONCE, aad, aad_len, tag, SEAL_TAG, in, out);
    mbedtls_gcm_free(&c);
    return ok;
}

bool seal_pair_new(SealPair *k) {
    mbedtls_ecp_group g;
    mbedtls_mpi d;
    mbedtls_ecp_point q;
    mbedtls_ecp_group_init(&g);
    mbedtls_mpi_init(&d);
    mbedtls_ecp_point_init(&q);
    size_t len = 0;
    bool ok = !mbedtls_ecp_group_load(&g, MBEDTLS_ECP_DP_SECP256R1) &&
              !mbedtls_ecdh_gen_public(&g, &d, &q, seal_rng, NULL) &&
              !mbedtls_mpi_write_binary(&d, k->secret, sizeof k->secret) &&
              !mbedtls_ecp_point_write_binary(&g, &q, MBEDTLS_ECP_PF_UNCOMPRESSED, &len, k->point, SEAL_POINT) &&
              len == SEAL_POINT;
    mbedtls_ecp_point_free(&q);
    mbedtls_mpi_free(&d);
    mbedtls_ecp_group_free(&g);
    return ok;
}

bool seal_pair_shared(const SealPair *k, const uint8_t theirs[SEAL_POINT], uint8_t out[32]) {
    mbedtls_ecp_group g;
    mbedtls_mpi d, z;
    mbedtls_ecp_point q;
    mbedtls_ecp_group_init(&g);
    mbedtls_mpi_init(&d);
    mbedtls_mpi_init(&z);
    mbedtls_ecp_point_init(&q);
    bool ok = !mbedtls_ecp_group_load(&g, MBEDTLS_ECP_DP_SECP256R1) &&
              !mbedtls_mpi_read_binary(&d, k->secret, sizeof k->secret) &&
              !mbedtls_ecp_point_read_binary(&g, &q, theirs, SEAL_POINT) && !mbedtls_ecp_check_pubkey(&g, &q) &&
              !mbedtls_ecdh_compute_shared(&g, &z, &q, &d, seal_rng, NULL) && !mbedtls_mpi_write_binary(&z, out, 32);
    mbedtls_ecp_point_free(&q);
    mbedtls_mpi_free(&z);
    mbedtls_mpi_free(&d);
    mbedtls_ecp_group_free(&g);
    return ok;
}

static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

int b64url_encode(const uint8_t *in, size_t n, char *out, size_t cap) {
    size_t len = n / 3 * 4 + (n % 3 ? n % 3 + 1 : 0);
    if (len + 1 > cap) return -1;
    char *o = out;
    for (size_t i = 0; i < n; i += 3) {
        size_t left = n - i;
        uint32_t v = (uint32_t)in[i] << 16 | (left > 1 ? (uint32_t)in[i + 1] << 8 : 0) | (left > 2 ? in[i + 2] : 0);
        *o++ = B64[v >> 18];
        *o++ = B64[v >> 12 & 63];
        if (left > 1) *o++ = B64[v >> 6 & 63];
        if (left > 2) *o++ = B64[v & 63];
    }
    *o = 0;
    return (int)len;
}

int b64url_decode(const char *in, size_t n, uint8_t *out, size_t cap) {
    if (n % 4 == 1 || n / 4 * 3 + (n % 4 ? n % 4 - 1 : 0) > cap) return -1;
    uint32_t v = 0;
    int bits = 0;
    size_t len = 0;
    for (size_t i = 0; i < n; i++) {
        const char *c = in[i] ? strchr(B64, in[i]) : NULL;
        if (!c) return -1;
        v = v << 6 | (uint32_t)(c - B64);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[len++] = (uint8_t)(v >> bits);
            v &= (1u << bits) - 1;
        }
    }
    return (int)len;
}
