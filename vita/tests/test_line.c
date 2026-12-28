#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/line.h"
#include "cJSON.h"
#include "test.h"

static char *slurp(const char *p) {
    FILE *f = fopen(p, "rb");
    if (!f) return NULL;
    char *b = calloc(1, 65536);
    if (fread(b, 1, 65535, f) == 0) b[0] = 0;
    fclose(f);
    return b;
}
static size_t unhex(const char *s, uint8_t *out) {
    size_t n = strlen(s) / 2;
    for (size_t i = 0; i < n; i++) {
        unsigned v;
        sscanf(s + 2 * i, "%2x", &v);
        out[i] = (uint8_t)v;
    }
    return n;
}
static uint8_t g_next[64];
static void fixed(void *out, size_t n) { memcpy(out, g_next, n); }
static const char *str(const cJSON *o, const char *k) { return cJSON_GetObjectItem(o, k)->valuestring; }

int main(void) {
    char *text = slurp("../../docs/remote-vectors.json");
    CHECK(text != NULL);
    cJSON *v = cJSON_Parse(text);
    CHECK(v != NULL);
    uint8_t key[32], buf[1024], made[1024];
    unhex(str(v, "key"), key);
    Line l;
    line_init(&l, str(v, "pid"), key);
    CHECK(!strcmp(l.out, "remote/0123456789abcdef/r") && !strcmp(l.in, "remote/0123456789abcdef/h"));
    LineMsg m;

    /* not up: nothing opens, nothing is sealed, and a welcome without a hello is none */
    size_t n = unhex(str(v, "welcome"), buf);
    CHECK(!line_open(&l, l.in, buf, n, &m));
    CHECK(line_seal(&l, "mode", "sofa", 4, made, sizeof made) == -1);

    unhex(str(v, "word"), g_next);
    l.random = fixed;
    uint8_t hello[LINE_HELLO_LEN], want[LINE_HELLO_LEN];
    line_hello(&l, hello);
    CHECK(unhex(str(v, "hello"), want) == sizeof want && !memcmp(hello, want, sizeof want));

    buf[20] ^= 1;
    CHECK(!line_open(&l, l.in, buf, n, &m) && !l.up);
    buf[20] ^= 1;
    CHECK(!line_open(&l, l.out, buf, n, &m)); /* our own topic */
    CHECK(!line_open(&l, l.in, buf, n - 1, &m));
    CHECK(line_open(&l, l.in, buf, n, &m) && m.kind == LINE_WELCOME && m.time == 1800000000 && l.up);
    CHECK(!line_open(&l, l.in, buf, n, &m)); /* once */
    const cJSON *keys = cJSON_GetObjectItem(v, "keys");
    unhex(str(keys, "r"), made);
    CHECK(!memcmp(made, l.kr, 32));
    unhex(str(keys, "h"), made);
    CHECK(!memcmp(made, l.kh, 32));

    const cJSON *x;
    int seen = 0;
    cJSON_ArrayForEach(x, cJSON_GetObjectItem(v, "messages")) {
        uint8_t body[256];
        size_t blen = unhex(str(x, "body"), body), slen = unhex(str(x, "sealed"), buf);
        if (!strcmp(str(x, "from"), "remote")) {
            unhex(str(x, "nonce"), g_next);
            CHECK(line_seal(&l, str(x, "topic"), body, blen, made, slen - 1) == -1 );
            l.sent = (uint64_t)buf[8] - 1; /* the try above must not have counted */
            CHECK(line_seal(&l, str(x, "topic"), body, blen, made, sizeof made) == (int)slen && !memcmp(made, buf, slen));
        } else {
            for (size_t i = 0; i < slen; i++) { /* any byte changed: dropped, and the counter stays */
                buf[i] ^= 0x10;
                CHECK(!line_open(&l, l.in, buf, slen, &m));
                buf[i] ^= 0x10;
            }
            CHECK(line_open(&l, l.in, buf, slen, &m) && m.kind == LINE_MESSAGE);
            CHECK(!strcmp(m.topic, str(x, "topic")) && m.len == blen && !memcmp(m.body, body, blen) && m.body[blen] == 0);
            free(m.body);
            CHECK(!line_open(&l, l.in, buf, slen, &m)); /* said before */
            seen++;
        }
    }
    CHECK(seen == 2);
    for (size_t i = 0; i < 40; i++) CHECK(!line_open(&l, l.in, buf, i, &m));

    /* a call; and a new hello keeps the old keys until its answer */
    uint8_t call = 1;
    CHECK(line_open(&l, l.in, &call, 1, &m) && m.kind == LINE_CALL);
    line_hello(&l, hello);
    CHECK(l.up);
    line_down(&l);
    CHECK(!l.up && !l.waiting);

    /* the counters of failed seals */
    line_init(&l, "0123456789abcdef", key);
    l.up = true;
    CHECK(line_seal(&l, "a", "b", 1, made, 10) == -1 && l.sent == 0);

    char b[100];
    uint8_t d[70];
    CHECK(b64url_encode((const uint8_t *)"\xff\xfe\xfd!", 4, b, sizeof b) == 6 && !strcmp(b, "__79IQ"));
    CHECK(b64url_decode("__79IQ", 6, d, sizeof d) == 4 && !memcmp(d, "\xff\xfe\xfd!", 4));
    CHECK(b64url_decode("__79I", 5, d, sizeof d) == -1 && b64url_decode("_/79", 4, d, sizeof d) == -1 && b64url_decode("__79IQ", 6, d, 3) == -1);
    SealPair one, two;
    uint8_t s1[32], s2[32], bad[65] = {4};
    CHECK(seal_pair_new(&one) && seal_pair_new(&two) && seal_pair_shared(&one, two.point, s1) && seal_pair_shared(&two, one.point, s2) && !memcmp(s1, s2, 32));
    CHECK(!seal_pair_shared(&one, bad, s1));
    cJSON_Delete(v);
    free(text);
    return TEST_RESULT();
}
