#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/pairs.h"
#include "test.h"

static const uint8_t KEY[32] = {1, 2, 3, 255};
#define PEM "-----BEGIN CERTIFICATE-----\\nAAAA\\n-----END CERTIFICATE-----\\n"
#define OFFER(pid, hub, b, more) "{\"pid\":\"" pid "\",\"hub\":\"" hub "\",\"n\":\"Studio \\u4e2d\",\"at\":5000,\"b\":" b more "}"
#define PLAIN "{\"h\":[\"10.0.0.2\",\"broker.example.org\"],\"p\":1883,\"t\":0}"
#define A "aaaaaaaaaaaaaaaa"
#define B "bbbbbbbbbbbbbbbb"
#define C "cccccccccccccccc"

static void t_remove_keeps_the_broker(void) {
    static Pairs ps;
    ps.n = 3;
    for (int i = 0; i < 3; i++) {
        snprintf(ps.p[i].pid, sizeof ps.p[i].pid, "%d", i);
        strcpy(ps.p[i].b.host[0], i == 1 ? "10.0.0.9" : "10.0.0.2");
        ps.p[i].b.n_hosts = 1;
        ps.p[i].b.port = 1883;
    }
    ps.active = 2;
    pairs_remove(&ps, 2);
    CHECK(ps.n == 2 && ps.active == 0); /* the one at the same broker, not its neighbour */
    ps.active = 1;
    pairs_remove(&ps, 0);
    CHECK(ps.n == 1 && ps.active == 0 && !strcmp(ps.p[0].pid, "1"));
}
static bool offer(const char *json, Pair *p) { return pair_from_offer(json, strlen(json), KEY, 1000, p); }

static void t_offer(void) {
    static Pair p;
    CHECK(offer(OFFER(A, C, PLAIN, ""), &p));
    CHECK_STR(p.pid, A);
    CHECK_STR(p.hub, C);
    CHECK_STR(p.name, "Studio 中");
    CHECK(p.ahead == 4000 && !memcmp(p.key, KEY, 32));
    CHECK(p.b.n_hosts == 2 && p.b.port == 1883 && p.b.how == HOW_PLAIN);
    CHECK_STR(p.b.host[1], "broker.example.org");
    CHECK(offer(OFFER(A, C, "{\"h\":[\"h\"],\"p\":8883,\"t\":1,\"sn\":\"localhost\",\"u\":\"me\",\"w\":\"p\\\"w\"}", ",\"ca\":\"" PEM "\""), &p));
    CHECK(p.b.how == HOW_CERT && strstr(p.b.ca, "BEGIN CERT"));
    CHECK_STR(p.b.name, "localhost");
    CHECK_STR(p.b.password, "p\"w");
    CHECK(offer(OFFER(A, C, "{\"h\":[\"h\"],\"p\":8883,\"t\":2,\"i\":\"vita\",\"y\":\"AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA\"}", ""), &p));
    CHECK(p.b.how == HOW_PSK && p.b.psk.key[0] == 1 && p.b.psk.key[31] == 32);
    /* nothing that would be less safe than meant, or half */
    const char *bad[] = {
        OFFER(A, C, "{\"h\":[\"h\"],\"p\":8883,\"t\":1}", ""),              /* a certificate without its authority */
        OFFER(A, C, "{\"h\":[\"h\"],\"p\":8883,\"t\":2,\"i\":\"vita\"}", ""), /* no key */
        OFFER(A, C, "{\"h\":[\"h\"],\"p\":8883,\"t\":3}", ""), OFFER(A, C, "{\"h\":[\"h\"],\"p\":8883}", ""),
        OFFER(A, C, "{\"h\":[],\"p\":1883,\"t\":0}", ""), OFFER(A, C, "{\"h\":[\"\"],\"p\":1883,\"t\":0}", ""),
        OFFER(A, C, "{\"h\":[\"h\"],\"p\":0,\"t\":0}", ""), OFFER(A, C, "{\"h\":[\"h\"],\"p\":70000,\"t\":0}", ""),
        OFFER("aaa", C, PLAIN, ""), OFFER("AAAAAAAAAAAAAAAA", C, PLAIN, ""), OFFER("aaaaaaa/aaaaaaaa", C, PLAIN, ""),
        "{", "[]", "{\"pid\":\"" A "\"}"};
    for (size_t i = 0; i < sizeof bad / sizeof *bad; i++) {
        CHECK(!offer(bad[i], &p));
    }
}

static void t_file(void) {
    static Pairs ps, back;
    static Pair p;
    const char *path = "build/pairs-test.txt";
    remove(path);
    CHECK(!pairs_load(&ps, path));
    pairs_init(&ps);
    CHECK(strlen(ps.far) == 16 && ps.n == 0);
    pairs_init(&back);
    CHECK(strcmp(ps.far, back.far));
    offer(OFFER(A, C, PLAIN, ""), &p);
    CHECK(pairs_add(&ps, &p) && ps.n == 1);
    offer(OFFER(B, C, "{\"h\":[\"h\"],\"p\":8883,\"t\":1,\"u\":\"me\",\"w\":\"pw\"}", ",\"ca\":\"" PEM "\""), &p);
    CHECK(pairs_add(&ps, &p) && ps.n == 1); /* the same computer again: only the newer counts */
    CHECK_STR(ps.p[0].pid, B);
    offer(OFFER(A, "dddddddddddddddd", PLAIN, ""), &p);
    CHECK(pairs_add(&ps, &p) && ps.n == 2 && ps.active == 1);
    CHECK(pairs_save(&ps, path));
    CHECK(pairs_load(&back, path) && back.n == 2 && back.active == 1);
    CHECK_STR(back.far, ps.far);
    CHECK(!memcmp(&back.p[0].b, &ps.p[0].b, sizeof back.p[0].b) && !memcmp(back.p[1].key, KEY, 32) && back.p[1].ahead == 4000);
    /* a broken line is left out, the others stay */
    FILE *f = fopen(path, "ab");
    fputs("{\"pid\":\"half\n\n# note\n", f);
    fclose(f);
    CHECK(pairs_load(&back, path) && back.n == 2);
    pairs_remove(&back, 0);
    CHECK(back.n == 1 && back.active == 0 && pairs_find(&back, A) == 0 && pairs_find(&back, B) == -1);
    for (int i = 0; i < MAX_PAIRS + 1; i++) {
        snprintf(p.hub, sizeof p.hub, "%016d", i);
        snprintf(p.pid, sizeof p.pid, "%016d", i);
        CHECK(pairs_add(&back, &p) == (i < MAX_PAIRS - 1));
    }
    CHECK(!pairs_save(&back, "build/none/pairs.txt"));
    remove(path);
}

static void t_same(void) {
    static Pair a, b;
    offer(OFFER(A, C, PLAIN, ""), &a);
    offer(OFFER(B, C, "{\"h\":[\"broker.example.org\"],\"p\":1883,\"t\":0,\"u\":\"x\"}", ""), &b);
    CHECK(target_same(&a.b, &b.b)); /* one address in common, whoever's login */
    b.b.port = 1884;
    CHECK(!target_same(&a.b, &b.b));
    offer(OFFER(B, C, "{\"h\":[\"broker.example.org\"],\"p\":1883,\"t\":1}", ",\"ca\":\"x\""), &b);
    CHECK(!target_same(&a.b, &b.b));
}

int main(void) {
    RUN(t_remove_keeps_the_broker);
    RUN(t_offer);
    RUN(t_file);
    RUN(t_same);
    return TEST_RESULT();
}
