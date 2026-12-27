#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/links.h"
#include "test.h"

#define A "aaaaaaaaaaaaaaaa"
#define B "bbbbbbbbbbbbbbbb"

/* The computers' side: what the remote says is opened with a Line whose directions are swapped. */
typedef struct {
    char topic[200];
    uint8_t *body;
    size_t len;
} Got;
static Got g_sent[64], g_told[64];
static int n_sent, n_told;
static bool g_down;

static void keep(Got *g, int *n, const char *topic, const void *body, size_t len) {
    if (*n == 64) return;
    Got *x = &g[(*n)++];
    snprintf(x->topic, sizeof x->topic, "%s", topic);
    x->body = calloc(1, len + 1);
    if (len) memcpy(x->body, body, len);
    x->len = len;
}
static void drop(Got *g, int *n) {
    while (*n) free(g[--*n].body);
}
static bool on_send(void *ud, const char *t, const void *b, size_t n) {
    (void)ud;
    if (!g_down) keep(g_sent, &n_sent, t, b, n);
    return !g_down;
}
static void on_tell(void *ud, const char *t, const uint8_t *b, size_t n) {
    (void)ud;
    keep(g_told, &n_told, t, b, n);
}
static bool told(const char *topic, const char *body) {
    for (int i = 0; i < n_told; i++)
        if (!strcmp(g_told[i].topic, topic) && !strcmp((char *)g_told[i].body, body)) return true;
    return false;
}

typedef struct {
    Line in, out; /* in: opens what the remote seals; out: seals what the hub says */
    char h[40], r[40];
} Hub;
static uint8_t g_key[2][32] = {{1}, {2}};
static Hub hub(const char *pid, const uint8_t key[32]) {
    Hub x;
    memset(&x, 0, sizeof x);
    line_init(&x.in, pid, key);
    line_init(&x.out, pid, key);
    snprintf(x.h, sizeof x.h, "remote/%s/h", pid);
    snprintf(x.r, sizeof x.r, "remote/%s/r", pid);
    return x;
}
static bool answer(Links *k, Hub *x, const uint8_t *hello, uint64_t now) { /* the hub's welcome, made here from the document */
    uint8_t w[1 + 16 + 8 + 32] = {3}, both[32];
    seal_random(w + 1, 16);
    int64_t time = seal_clock() + 90000;
    for (int i = 0; i < 8; i++) w[17 + i] = (uint8_t)(time >> (56 - 8 * i));
    Part p[] = {{"welcome", 7}, {x->in.pid, 16}, {hello + 1, 16}, {w + 1, 16}, {w + 17, 8}};
    seal_hmac(x->in.key, 32, p, 5, w + 25);
    memcpy(both, hello + 1, 16);
    memcpy(both + 16, w + 1, 16);
    uint8_t kr[32], kh[32];
    seal_hkdf(both, 32, x->in.key, 32, "remote v1 r", kr, 32);
    seal_hkdf(both, 32, x->in.key, 32, "remote v1 h", kh, 32);
    line_down(&x->in);
    line_down(&x->out);
    x->in.up = x->out.up = true;
    memcpy(x->in.kh, kr, 32);
    snprintf(x->in.in, sizeof x->in.in, "%s", x->r);
    memcpy(x->out.kr, kh, 32);
    snprintf(x->out.out, sizeof x->out.out, "%s", x->h);
    return links_take(k, x->h, w, sizeof w, now);
}
static void say(Links *k, Hub *x, const char *topic, const char *body, uint64_t now) {
    static uint8_t buf[4096];
    int n = line_seal(&x->out, topic, body, strlen(body), buf, sizeof buf);
    CHECK(n > 0 && links_take(k, x->h, buf, (size_t)n, now));
}
/* The next thing the remote sealed for this hub, "topic=body"; "" for none. */
static const char *heard(Hub *x) {
    static char out[4096];
    out[0] = 0;
    for (int i = 0; i < n_sent; i++) {
        LineMsg m;
        if (strcmp(g_sent[i].topic, x->r) || g_sent[i].body[0] != 4) continue;
        g_sent[i].topic[0] = 0;
        CHECK(line_open(&x->in, x->r, g_sent[i].body, g_sent[i].len, &m));
        snprintf(out, sizeof out, "%s=%s", m.topic, (char *)m.body);
        free(m.body);
        return out;
    }
    return out;
}
static const uint8_t *hello(Hub *x) {
    for (int i = n_sent - 1; i >= 0; i--)
        if (!strcmp(g_sent[i].topic, x->r) && g_sent[i].body[0] == 2) return g_sent[i].body;
    return NULL;
}
static bool pub(Links *k, const char *topic, const char *body) { return links_publish(k, topic, (const uint8_t *)body, strlen(body)); }

static Links k;
static Hub a, b;
static void start(bool desk) {
    static Pairs ps;
    memset(&ps, 0, sizeof ps);
    strcpy(ps.far, "ffffffffffffffff");
    const char *pids[] = {A, B, "eeeeeeeeeeeeeeee"};
    for (int i = 0; i < 3; i++) {
        Pair *p = &ps.p[ps.n++];
        strcpy(p->pid, pids[i]);
        snprintf(p->hub, sizeof p->hub, "%016d", i);
        memcpy(p->key, g_key[i % 2], 32);
        snprintf(p->name, sizeof p->name, "Mac %d", i);
        strcpy(p->b.host[0], i == 2 ? "10.0.0.9" : "10.0.0.2");
        p->b.n_hosts = 1;
        p->b.port = 1883;
    }
    drop(g_sent, &n_sent);
    drop(g_told, &n_told);
    g_down = false;
    links_free(&k);
    links_init(&k, &ps, desk, on_send, on_tell, NULL);
    a = hub(A, g_key[0]);
    b = hub(B, g_key[1]);
}
static void both_up(bool desk) {
    start(desk);
    CHECK(links_connected(&k, 1000));
    CHECK(answer(&k, &a, hello(&a), 1010) && answer(&k, &b, hello(&b), 1020));
}

static void t_topics(void) {
    start(false);
    CHECK(k.n == 2 && links_count_topics(&k) == 4); /* the third is at another broker */
    char t[40];
    links_topic(&k, 0, t);
    CHECK_STR(t, "remote/" A "/h");
    links_topic(&k, 3, t);
    CHECK_STR(t, "remote/0000000000000001/gone");
    links_will(&k, t);
    CHECK_STR(t, "remote/ffffffffffffffff/gone");
}
static void t_joins(void) {
    both_up(false);
    CHECK_STR(heard(&a), "mode=sofa"); /* the first word: only now are we there */
    CHECK_STR(heard(&b), "mode=sofa");
    CHECK(k.l[0].state == LINK_HERE && k.clocked >= 0);
    CHECK(links_set_desk(&k, true));
    CHECK_STR(heard(&a), "mode=desk");
    CHECK_STR(heard(&b), "mode=desk");
    /* asked again and again, it answers at most once a second */
    uint8_t call = 1;
    drop(g_sent, &n_sent);
    links_take(&k, a.h, &call, 1, 1500);
    CHECK(hello(&a) == NULL);
    links_tick(&k, 2100);
    CHECK(hello(&a) != NULL);
}
static void t_routes(void) {
    both_up(false);
    heard(&a), heard(&b);
    say(&k, &a, "session/s1/status", "{\"state\":\"idle\"}", 1100);
    say(&k, &b, "session/s2/status", "{\"state\":\"idle\"}", 1100);
    CHECK(told("claude/session/s1/status", "{\"state\":\"idle\"}") && told("claude/session/s2/status", "{\"state\":\"idle\"}"));
    CHECK(pub(&k, "claude/session/s2/response/r9", "{}"));
    CHECK_STR(heard(&a), "");
    CHECK_STR(heard(&b), "session/s2/response/r9={}");
    links_voice_for(&k, "s1");
    pub(&k, "claude/voice/v/0", "xx");
    pub(&k, "claude/voice/v/end", "{}");
    CHECK_STR(heard(&a), "voice/v/0=xx");
    CHECK_STR(heard(&a), "voice/v/end={}");
    pub(&k, "claude/session/s1/status", "");
    CHECK_STR(heard(&a), "session/s1/status=");
    int before = n_sent;
    pub(&k, "claude/session/unknown/response/r", "{}");
    pub(&k, "claude/session/s2/turn", "");
    pub(&k, "claude/session/s2/voice", ""); /* nothing is kept at the broker, so there is nothing to clear */
    pub(&k, "claude/psv/mode", "desk");
    CHECK(n_sent == before);
    /* one computer cannot speak for the sessions of the other */
    drop(g_told, &n_told);
    say(&k, &a, "session/s2/status", "", 1200);
    say(&k, &a, "session/s2/request/r", "{}", 1200);
    CHECK(n_told == 0);
    /* junk is dropped */
    CHECK(links_take(&k, a.h, (const uint8_t *)"\4junk", 5, 1200) && links_take(&k, "remote/x/h", (const uint8_t *)"", 0, 1200));
}
static void t_held(void) {
    both_up(false);
    heard(&a);
    say(&k, &a, "session/s1/status", "{}", 1100);
    pub(&k, "claude/session/s1/reply", "{\"id\":\"m1\",\"kind\":\"text\"}");
    CHECK_STR(heard(&a), "session/s1/reply={\"id\":\"m1\",\"kind\":\"text\"}");
    links_disconnected(&k); /* nobody has said that it arrived */
    CHECK(k.l[0].state == LINK_AWAY);
    pub(&k, "claude/session/s1/response/r1", "{}"); /* an answer to a request that is void now */
    links_connected(&k, 5000);
    answer(&k, &a, hello(&a), 5010);
    CHECK_STR(heard(&a), "mode=sofa");
    CHECK_STR(heard(&a), "session/s1/reply={\"id\":\"m1\",\"kind\":\"text\"}");
    CHECK_STR(heard(&a), "");
    say(&k, &a, "session/s1/reply_state", "{\"id\":\"other\",\"state\":\"received\"}", 5020);
    CHECK(k.n_held == 1);
    say(&k, &a, "session/s1/reply_state", "{\"id\":\"m1\",\"state\":\"received\"}", 5020);
    CHECK(k.n_held == 0 && told("claude/session/s1/reply_state", "{\"id\":\"m1\",\"state\":\"received\"}"));
    /* taken back before it could go */
    links_disconnected(&k);
    pub(&k, "claude/session/s1/reply", "{\"id\":\"m2\"}");
    CHECK(k.n_held == 1);
    pub(&k, "claude/session/s1/reply", "");
    CHECK(k.n_held == 0);
}
static void t_comes_back(void) {
    both_up(false);
    say(&k, &a, "session/s1/status", "{}", 1100);
    say(&k, &a, "session/s1/request/r1", "{}", 1100);
    say(&k, &a, "session/gone/status", "{}", 1100);
    say(&k, &b, "session/s2/status", "{}", 1100);
    drop(g_told, &n_told);
    /* anybody can say it, and an old last will comes late: it is asked first */
    drop(g_sent, &n_sent);
    links_take(&k, "remote/0000000000000000/gone", NULL, 0, 3000);
    CHECK(k.l[0].state == LINK_HERE && hello(&a) != NULL && !told("claude/session/s1/request/r1", ""));
    answer(&k, &a, hello(&a), 3100);
    say(&k, &a, "session/s1/status", "{}", 3110);
    say(&k, &a, "session/s1/request/r1", "{}", 3110);
    say(&k, &a, "session/gone/status", "{}", 3110);
    links_tick(&k, 7000);
    CHECK(k.l[0].state == LINK_HERE);
    /* said over and over, it is asked once a second at most */
    drop(g_sent, &n_sent);
    links_take(&k, "remote/0000000000000000/gone", NULL, 0, 7010);
    CHECK(n_sent == 1);
    answer(&k, &a, hello(&a), 7020);
    drop(g_sent, &n_sent);
    links_take(&k, "remote/0000000000000000/gone", NULL, 0, 7030);
    CHECK(hello(&a) == NULL);
    links_tick(&k, 8020);
    CHECK(hello(&a) != NULL);
    answer(&k, &a, hello(&a), 8030);
    say(&k, &a, "session/s1/status", "{}", 8040);
    say(&k, &a, "session/s1/request/r1", "{}", 8040);
    say(&k, &a, "session/gone/status", "{}", 8040);
    drop(g_told, &n_told);
    drop(g_sent, &n_sent);
    links_take(&k, "remote/0000000000000000/gone", NULL, 0, 9100); /* and this time nobody answers */
    links_take(&k, "remote/0000000000000000/gone", NULL, 0, 9200);
    CHECK(n_sent == 1);
    links_tick(&k, 12200); /* its computer sleeps: what it asked cannot be answered */
    CHECK(k.l[0].state == LINK_AWAY && k.l[1].state == LINK_HERE);
    CHECK(told("claude/session/s1/request/r1", "") && !told("claude/session/s1/status", ""));
    drop(g_sent, &n_sent);
    links_tick(&k, 40000);
    CHECK(hello(&a) != NULL && hello(&b) == NULL);
    answer(&k, &a, hello(&a), 40010);
    say(&k, &a, "session/s1/status", "{}", 40020);
    drop(g_told, &n_told);
    links_tick(&k, 41000);
    CHECK(n_told == 0);
    links_tick(&k, 46000); /* it has not told of this one again */
    CHECK(told("claude/session/gone/status", "") && n_told == 1);
}
static void t_words(void) {
    both_up(false);
    say(&k, &a, "session/s1/status", "{}", 1100);
    say(&k, &a, "busy", "{\"by\":\"Sofa\"}", 1200);
    CHECK(k.l[0].state == LINK_BUSY && told("claude/session/s1/status", ""));
    CHECK_STR(k.l[0].by, "Sofa");
    say(&k, &a, "busy", "{\"by\":null}", 1250); /* given the place back, with nothing to show */
    CHECK(k.l[0].state == LINK_HERE && !k.l[0].by[0]);
    say(&k, &a, "session/s1/status", "{}", 1300);
    CHECK(k.l[0].state == LINK_HERE);
    while (*heard(&a)) {}
    say(&k, &a, "broker", "{\"b\":{\"h\":[\"10.9.9.9\"],\"p\":1884,\"t\":0}}", 1400);
    CHECK(k.moved == 0 && k.l[0].pair.b.port == 1884);
    CHECK_STR(heard(&a), "broker=");
    k.moved = -1;
    say(&k, &a, "broker", "{\"b\":{\"h\":[\"x\"],\"p\":1884,\"t\":1}}", 1400); /* no authority: not taken */
    CHECK(k.moved == -1 && k.l[0].pair.b.port == 1884);
    CHECK_STR(heard(&a), "");
    say(&k, &a, "removed", "", 1500);
    CHECK(k.removed == 0 && k.l[0].state == LINK_AWAY);
    g_down = true;
    CHECK(!links_set_desk(&k, true));
}
static void t_leaves(void) {
    both_up(false);
    drop(g_sent, &n_sent);
    links_leave(&k);
    CHECK(n_sent == 1 && g_sent[0].len == 0);
    CHECK_STR(g_sent[0].topic, "remote/ffffffffffffffff/gone");
}

int main(void) {
    RUN(t_topics);
    RUN(t_joins);
    RUN(t_routes);
    RUN(t_held);
    RUN(t_comes_back);
    RUN(t_words);
    RUN(t_leaves);
    links_free(&k);
    drop(g_sent, &n_sent);
    drop(g_told, &n_told);
    return TEST_RESULT();
}
