#include <mbedtls/ecp.h>
#include <mbedtls/pk.h>
#include <mbedtls/x509_crt.h>
#include <string.h>

#include "../src/seal.h"
#include "../src/tlscheck.h"
#include "test.h"

static void key_new(mbedtls_pk_context *k) {
    mbedtls_pk_init(k);
    CHECK(!mbedtls_pk_setup(k, mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY)));
    CHECK(!mbedtls_ecp_gen_key(MBEDTLS_ECP_DP_SECP256R1, mbedtls_pk_ec(*k), seal_rng, NULL));
}
static void make(const char *name, mbedtls_pk_context *key, const char *by, mbedtls_pk_context *by_key, bool ca, const char *from,
                 const char *to, mbedtls_x509_crt *out) {
    mbedtls_x509write_cert w;
    mbedtls_x509write_crt_init(&w);
    unsigned char serial = 1, der[1024];
    mbedtls_x509write_crt_set_subject_key(&w, key);
    mbedtls_x509write_crt_set_issuer_key(&w, by_key);
    CHECK(!mbedtls_x509write_crt_set_subject_name(&w, name) && !mbedtls_x509write_crt_set_issuer_name(&w, by));
    mbedtls_x509write_crt_set_md_alg(&w, MBEDTLS_MD_SHA256);
    mbedtls_x509write_crt_set_version(&w, MBEDTLS_X509_CRT_VERSION_3);
    CHECK(!mbedtls_x509write_crt_set_serial_raw(&w, &serial, 1) && !mbedtls_x509write_crt_set_validity(&w, from, to));
    CHECK(!mbedtls_x509write_crt_set_basic_constraints(&w, ca, -1));
    int n = mbedtls_x509write_crt_der(&w, der, sizeof der, seal_rng, NULL);
    CHECK(n > 0);
    mbedtls_x509_crt_init(out);
    if (n > 0) CHECK(!mbedtls_x509_crt_parse_der(out, der + sizeof der - n, (size_t)n));
    mbedtls_x509write_crt_free(&w);
}

int main(void) {
    mbedtls_pk_context ca_key, other_key, key;
    mbedtls_x509_crt ca, other, leaf;
    key_new(&ca_key);
    key_new(&other_key);
    key_new(&key);
    make("CN=Home", &ca_key, "CN=Home", &ca_key, true, "20260101000000", "20360101000000", &ca);
    make("CN=Home", &other_key, "CN=Home", &other_key, true, "20260101000000", "20360101000000", &other);
    make("CN=broker.home", &key, "CN=Home", &ca_key, false, "20400101000000", "20410101000000", &leaf); /* this computer's clock is 14 years behind */
    uint32_t flags;
    TlsCheck c = {2222222222, 0}; /* 2040-06-02 */
    /* the authority is over by then: mbed TLS asks about it as well */
    mbedtls_x509_crt_free(&ca);
    make("CN=Home", &ca_key, "CN=Home", &ca_key, true, "20260101000000", "20500101000000", &ca);
    CHECK(mbedtls_x509_crt_verify(&leaf, &ca, NULL, "broker.home", &flags, NULL, NULL) != 0);
    CHECK(mbedtls_x509_crt_verify(&leaf, &ca, NULL, "broker.home", &flags, tls_check, &c) == 0 && flags == 0);
    CHECK(mbedtls_x509_crt_verify(&leaf, &other, NULL, "broker.home", &flags, tls_check, &c) != 0 && !tls_only_dates(flags));
    CHECK(mbedtls_x509_crt_verify(&leaf, &ca, NULL, "elsewhere.home", &flags, tls_check, &c) != 0 && !tls_only_dates(flags));
    /* the edges: 2040-01-01 and 2041-01-01, 00:00 UTC */
    const struct { int64_t now; bool ok; } at[] = {{2208988799, false}, {2208988800, true}, {2240611200, true}, {2240611201, false}, {0, false}};
    for (size_t i = 0; i < sizeof at / sizeof *at; i++) {
        c.now = at[i].now;
        bool ok = mbedtls_x509_crt_verify(&leaf, &ca, NULL, "broker.home", &flags, tls_check, &c) == 0;
        CHECK(ok == at[i].ok);
        CHECK(ok || tls_only_dates(flags));
    }
    c.now = 0; /* the computer's time as it was once known, and since then the own clock has been set right */
    c.own = 2222222222;
    CHECK(mbedtls_x509_crt_verify(&leaf, &ca, NULL, "broker.home", &flags, tls_check, &c) == 0);
    CHECK(!tls_only_dates(0));
    uint8_t pin[32];
    seal_sha256(leaf.pk_raw.p, leaf.pk_raw.len, pin);
    CHECK(tls_pinned(&leaf, pin) && !tls_pinned(&ca, pin) && !tls_pinned(NULL, pin));
    mbedtls_x509_crt_free(&leaf);
    mbedtls_x509_crt_free(&other);
    mbedtls_x509_crt_free(&ca);
    mbedtls_pk_free(&key);
    mbedtls_pk_free(&other_key);
    mbedtls_pk_free(&ca_key);
    return TEST_RESULT();
}
