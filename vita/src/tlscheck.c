#include "tlscheck.h"

#include "seal.h"

#define DATES (MBEDTLS_X509_BADCERT_EXPIRED | MBEDTLS_X509_BADCERT_FUTURE)

/* Days since 1970 of a date of the Gregorian calendar. */
static int64_t days(int y, int m, int d) {
    y -= m <= 2;
    int64_t era = y / 400;
    int yoe = (int)(y - era * 400), doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    return era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
}
static int64_t seconds(const mbedtls_x509_time *t) {
    return days(t->year, t->mon, t->day) * 86400 + t->hour * 3600 + t->min * 60 + t->sec;
}

int tls_check(void *ctx, mbedtls_x509_crt *crt, int depth, uint32_t *flags) {
    (void)depth;
    const TlsCheck *c = ctx;
    *flags &= ~(uint32_t)DATES;
    int64_t from = seconds(&crt->valid_from), to = seconds(&crt->valid_to);
    if (c->own >= from && c->own <= to) return 0;
    if (c->now > to) *flags |= MBEDTLS_X509_BADCERT_EXPIRED;
    if (c->now < from) *flags |= MBEDTLS_X509_BADCERT_FUTURE;
    return 0;
}

bool tls_only_dates(uint32_t flags) { return flags && !(flags & ~(uint32_t)DATES); }

bool tls_pinned(const mbedtls_x509_crt *crt, const uint8_t pin[32]) {
    uint8_t got[32];
    if (!crt || !crt->pk_raw.len) return false;
    seal_sha256(crt->pk_raw.p, crt->pk_raw.len, got);
    return seal_same(got, pin, 32);
}
