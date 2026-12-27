#include "pairing.h"

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>

#include "handshake.h"
#include "mqtt_client.h"
#include "plat.h"
#include "scan.h"

#define PIC_W 640
#define PIC_H 480
#define SCAN_EVERY_MS 200
#define ANSWER_MS 10000   /* a computer that is there answers at once */
#define PERSON_MS 125000  /* the office's window is open for 120 s */
#define SEARCH_EVERY_MS 1000
#define FRAME_MAX 16384
#define SKIPPED 8
#define CODE_TEXT 2048

static struct {
    volatile int run;     /* counts up: a thread that has another number ends */
    volatile bool digits; /* asked for them, or for another computer */
    PairView v;
    Pair pair;
    int kept; /* 0 not yet, 1 yes, -1 no */
    char far[PID_BYTES], name[64];
    uint8_t gray[PIC_W * PIC_H];
    bool want, full;
    uint64_t next_ms;
} g;
static int g_mine; /* of the thread: its number */

static bool on(void) { return g.run == g_mine; }
static void step(PairStep s) {
    plat_lock();
    if (on()) g.v.step = s;
    plat_unlock();
}
static void note(const char *text) {
    plat_lock();
    if (on()) g.v.note = text;
    plat_unlock();
}
static void fail(const char *text) {
    plat_lock();
    if (on()) g.v.step = PAIR_FAILED, g.v.note = text;
    plat_unlock();
}
static void named(const char *name) {
    plat_lock();
    if (on()) memcpy(g.v.name, name, sizeof g.v.name);
    plat_unlock();
}

/* The offer is in g.pair: waits until the app has written it down. */
static bool kept(void) {
    step(PAIR_KEEP);
    while (on() && !g.kept) plat_sleep(20);
    if (on() && g.kept < 0) fail("Couldn't save it on the memory card");
    return on() && g.kept > 0;
}

/* ---------- by a code ---------- */

typedef struct {
    Handshake h;
    PairCode code;
    bool agreed, offered, done;
} Scan;

static void scan_message(const char *topic, const uint8_t *body, size_t len, void *ud) {
    (void)topic;
    Scan *s = ud;
    if (!s->agreed) {
        if (!hs_scan_answer(&s->h, &s->code, body, len)) return; /* somebody else's */
        s->agreed = true;
        plat_lock();
        if (on()) memcpy(g.v.check, s->h.check, sizeof g.v.check), g.v.step = PAIR_CHECK;
        plat_unlock();
    } else if (!s->offered) {
        static Pair p; /* large */
        if (!hs_offer(&s->h, body, len, seal_clock(), &p)) return;
        plat_lock();
        if (on()) g.pair = p, s->offered = true;
        plat_unlock();
        seal_wipe(&p, sizeof p);
    } else if (hs_done(&s->h, body, len)) {
        s->done = true;
    }
}

static const char *why_not(const MqttClient *c) {
    switch (c ? mqtt_last_error(c) : MQTT_ERR_TLS) {
    case MQTT_ERR_LOGIN: return "The broker refused its user or password";
    case MQTT_ERR_CERT: return "Another broker answered than the code's";
    case MQTT_ERR_KEY: return "The broker refused its key";
    case MQTT_ERR_TLS: return "No encrypted connection to the broker";
    default: return "Can't reach the broker from this network";
    }
}

/* False: not a code to go on with; keep looking. */
static bool by_code(const char *text) {
    static Scan s;
    static uint8_t out[2048];
    CodeResult r = code_read(text, &s.code);
    if (r != CODE_OK) {
        note(r == CODE_FOREIGN ? "That is not a pairing code" : r == CODE_NEWER ? "This code is for a newer version of this app" :
             "This code can't be read; ask for a new one");
        return false;
    }
    note(NULL);
    named(s.code.name);
    step(PAIR_JOIN);
    s.agreed = s.offered = s.done = false;
    MqttClient *c = NULL;
    const char *why = "Can't reach the broker from this network";
    char id[20], from[40], to[40];
    uint8_t rnd[4];
    seal_random(rnd, sizeof rnd);
    snprintf(id, sizeof id, "psv-pair-%02x%02x%02x%02x", rnd[0], rnd[1], rnd[2], rnd[3]);
    snprintf(from, sizeof from, "remote/%s/p/h", s.code.id);
    snprintf(to, sizeof to, "remote/%s/p/r", s.code.id);
    for (int h = 0; h < s.code.b.n_hosts && !c && on(); h++) {
        c = mqtt_create_for(&s.code.b, h, id, seal_clock());
        if (c && mqtt_connect(c, NULL, NULL, 0, 30) == 0) break;
        why = why_not(c);
        mqtt_destroy(c);
        c = NULL;
    }
    int n = -1;
    bool ready = c && hs_begin(&s.h, g.far, g.name, false) && mqtt_subscribe(c, from, 1) == 0 &&
                 (n = hs_scan_hello(&s.h, &s.code, out, sizeof out)) > 0 && mqtt_publish(c, to, out, (size_t)n, 1, 0) >= 0;
    uint64_t t = plat_ms();
    bool up = ready;
    while (on() && up && !s.offered && plat_ms() - t < (s.agreed ? PERSON_MS : ANSWER_MS)) up = mqtt_poll(c, 50, scan_message, &s) >= 0;
    if (!ready) fail(why);
    else if (s.offered && kept()) {
        uint8_t word[SEAL_MAC];
        hs_stored(&s.h, word);
        int sent = mqtt_publish(c, to, word, sizeof word, 1, 0);
        for (t = plat_ms(); sent >= 0 && !s.done && plat_ms() - t < 5000;)
            if (mqtt_poll(c, 50, scan_message, &s) < 0) break;
        if (!s.done) /* its window was closed just then, or it could not store it */
            note("Check that the computer says so too");
        step(PAIR_DONE);
    } else if (!s.offered) {
        fail(!up ? "The connection to the broker was lost" : s.agreed ? "The computer didn't say yes" :
             "The computer doesn't answer; is its code still on the screen?");
    }
    mqtt_destroy(c);
    hs_end(&s.h);
    seal_wipe(&s, sizeof s);
    seal_wipe(out, sizeof out);
    return true;
}

static void look(void) {
    static uint8_t pic[PIC_W * PIC_H];
    static char text[CODE_TEXT];
    while (on() && !g.digits) {
        plat_lock();
        bool full = g.full;
        if (full) memcpy(pic, g.gray, sizeof pic);
        g.full = false;
        g.want = true;
        plat_unlock();
        if (full && scan_gray(pic, PIC_W, PIC_H, text, sizeof text) > 0 && by_code(text)) break;
        plat_sleep(20);
    }
    scan_free();
    seal_wipe(pic, sizeof pic);
    seal_wipe(text, sizeof text);
}

/* ---------- with digits ---------- */

/* A computer in this network whose pairing window is open. */
static bool search(struct sockaddr_in *found, uint32_t *skip, int *n_skip) {
    int s = socket(AF_INET, SOCK_DGRAM, 0), yes = 1;
    if (s < 0) return false;
    setsockopt(s, SOL_SOCKET, SO_BROADCAST, &yes, sizeof yes);
    uint64_t next = 0, start = plat_ms();
    bool ok = false;
    while (on() && !g.digits && !ok) {
        if (plat_ms() >= next) {
            uint32_t to[2];
            int port, n = plat_search(to, &port);
            for (int i = 0; i < n; i++) {
                struct sockaddr_in a;
                memset(&a, 0, sizeof a);
                a.sin_family = AF_INET;
                a.sin_port = htons((uint16_t)port);
                a.sin_addr.s_addr = to[i];
                sendto(s, "AR?1", 4, 0, (struct sockaddr *)&a, sizeof a);
            }
            next = plat_ms() + SEARCH_EVERY_MS;
            if (plat_ms() - start > 3 * SEARCH_EVERY_MS) *n_skip = 0; /* only the skipped ones are there: again */
            if (plat_ms() - start > 5 * SEARCH_EVERY_MS) note("Open Settings > Remote > Add on the computer, in the same network");
        }
        fd_set r;
        FD_ZERO(&r);
        FD_SET(s, &r);
        struct timeval tv = {0, 50000};
        if (select(s + 1, &r, NULL, NULL, &tv) <= 0) continue;
        char m[512], name[64];
        socklen_t len = sizeof *found;
        int port, n = (int)recvfrom(s, m, sizeof m, 0, (struct sockaddr *)found, &len);
        if (n <= 0 || !near_read(m, (size_t)n, name, &port)) continue;
        bool skipped = false;
        for (int i = 0; i < *n_skip; i++) skipped = skipped || skip[i] == found->sin_addr.s_addr;
        if (skipped) continue;
        found->sin_port = htons((uint16_t)port);
        named(name);
        ok = true;
    }
    close(s);
    return ok;
}

static bool ready(int s, bool write, uint64_t until) {
    while (on() && !g.digits && plat_ms() < until) {
        fd_set f;
        FD_ZERO(&f);
        FD_SET(s, &f);
        struct timeval tv = {0, 50000};
        if (select(s + 1, write ? NULL : &f, write ? &f : NULL, NULL, &tv) > 0) return true;
    }
    return false;
}
static bool all(int s, uint8_t *p, size_t n, bool write, uint64_t until) {
    while (n) {
        if (!ready(s, write, until)) return false;
        int k = (int)(write ? send(s, p, n, 0) : recv(s, p, n, 0));
        if (k < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) continue;
        if (k <= 0) return false;
        p += k;
        n -= (size_t)k;
    }
    return true;
}
static bool say(int s, const uint8_t *m, size_t n) {
    uint8_t buf[4 + 1024];
    if (n > 1024) return false;
    buf[0] = buf[1] = 0, buf[2] = (uint8_t)(n >> 8), buf[3] = (uint8_t)n;
    memcpy(buf + 4, m, n);
    return all(s, buf, n + 4, true, plat_ms() + 3000);
}
static int hear(int s, uint8_t *m, uint64_t until) {
    uint8_t l[4];
    if (!all(s, l, 4, false, until)) return -1;
    size_t n = (size_t)l[0] << 24 | (size_t)l[1] << 16 | (size_t)l[2] << 8 | l[3];
    return n && n <= FRAME_MAX && all(s, m, n, false, plat_ms() + 3000) ? (int)n : -1;
}

/* The words with one computer; true when the person has been asked at its end. */
static const char *talk(int s, Handshake *h, uint8_t *m) {
    uint8_t mark[32];
    hs_bind(h, mark);
    int n;
    if (!say(s, mark, sizeof mark) || (n = hear(s, m, plat_ms() + ANSWER_MS)) < 0 || !hs_digits_answer(h, m, (size_t)n) ||
        !say(s, (const uint8_t *)h->said, strlen(h->said)))
        return "The computer doesn't answer";
    plat_lock();
    if (on()) memcpy(g.v.digits, h->digits, sizeof g.v.digits), g.v.step = PAIR_DIGITS, g.v.note = NULL;
    plat_unlock();
    static Pair p;
    if ((n = hear(s, m, plat_ms() + PERSON_MS)) < 0 || !hs_offer(h, m, (size_t)n, seal_clock(), &p)) return "The computer ended it";
    uint8_t word[SEAL_MAC];
    hs_stored(h, word);
    bool said = say(s, word, sizeof word);
    if (said) {
        plat_lock();
        if (on()) g.pair = p, g.v.step = PAIR_SURE; /* kept once the person has seen it there */
        plat_unlock();
        ready(s, false, plat_ms() + 2000); /* until it closes */
    }
    seal_wipe(&p, sizeof p);
    return said ? NULL : "The computer ended it";
}

static void digits(void) {
    static uint8_t m[FRAME_MAX];
    uint32_t skip[SKIPPED];
    int n_skip = 0;
    while (on()) {
        struct sockaddr_in a;
        g.digits = false;
        plat_lock();
        if (on()) g.v.step = PAIR_SEARCH, g.v.name[0] = g.v.digits[0] = 0, g.v.note = NULL;
        plat_unlock();
        if (!search(&a, skip, &n_skip)) {
            if (on() && !g.digits) fail("No network");
            if (on() && g.digits) continue;
            return;
        }
        int s = socket(AF_INET, SOCK_STREAM, 0);
        const char *why = "The computer doesn't answer";
        Handshake h;
        memset(&h, 0, sizeof h);
        if (s >= 0) {
            fcntl(s, F_SETFL, fcntl(s, F_GETFL, 0) | O_NONBLOCK);
            int e = 0;
            socklen_t el = sizeof e;
            bool up = connect(s, (struct sockaddr *)&a, sizeof a) == 0 || errno == EINPROGRESS;
            up = up && ready(s, true, plat_ms() + 3000) && getsockopt(s, SOL_SOCKET, SO_ERROR, &e, &el) == 0 && e == 0;
            if (up && hs_begin(&h, g.far, g.name, true)) why = talk(s, &h, m);
            close(s);
        }
        hs_end(&h);
        seal_wipe(m, sizeof m);
        if (on() && g.digits && g.v.step != PAIR_SURE) { /* another computer */
            if (n_skip == SKIPPED) n_skip = 0;
            skip[n_skip++] = a.sin_addr.s_addr;
            continue;
        }
        if (why) fail(why);
        return;
    }
}

static void work(void) {
    plat_lock();
    g_mine = g.run;
    plat_unlock();
    if (g.v.camera) look();
    if (on() && g.digits) digits();
}

/* ---------- the app's side ---------- */

bool pairing_open(const char *far, const char *name, bool camera) {
    plat_join(1); /* the last one, if it has not ended yet */
    plat_lock();
    memset(&g.v, 0, sizeof g.v);
    seal_wipe(&g.pair, sizeof g.pair);
    g.kept = 0;
    g.want = g.full = false;
    g.digits = !camera;
    g.v.camera = camera;
    g.v.step = camera ? PAIR_SCAN : PAIR_SEARCH;
    snprintf(g.far, sizeof g.far, "%s", far);
    snprintf(g.name, sizeof g.name, "%s", name);
    plat_unlock();
    if (plat_run(1, work)) return true;
    pairing_close();
    return false;
}

void pairing_close(void) {
    plat_lock();
    g.run++;
    g.v.step = PAIR_OFF;
    seal_wipe(&g.pair, sizeof g.pair);
    plat_unlock();
}

void pairing_stop(void) {
    pairing_close();
    plat_join(1);
}

PairView pairing_view(void) {
    plat_lock();
    PairView v = g.v;
    plat_unlock();
    return v;
}

void pairing_picture(const uint32_t *abgr) {
    uint64_t now = plat_ms();
    plat_lock();
    bool take = g.v.step == PAIR_SCAN && g.want && !g.full && now >= g.next_ms;
    if (take) g.want = false;
    plat_unlock();
    if (!take) return;
    scan_to_gray(abgr, g.gray, PIC_W * PIC_H); /* the thread does not look before full */
    plat_lock();
    g.full = true;
    g.next_ms = now + SCAN_EVERY_MS;
    plat_unlock();
}

void pairing_digits(void) {
    plat_lock();
    PairStep s = g.v.step;
    if (s == PAIR_SCAN || s == PAIR_SEARCH || s == PAIR_DIGITS) g.digits = true;
    plat_unlock();
}

bool pairing_offer(Pair *out) {
    plat_lock();
    bool ok = g.v.step == PAIR_KEEP || g.v.step == PAIR_SURE;
    if (ok) *out = g.pair;
    plat_unlock();
    return ok;
}
void pairing_kept(bool ok) {
    plat_lock();
    if (g.v.step == PAIR_KEEP && !g.kept) g.kept = ok ? 1 : -1;
    plat_unlock();
}
void pairing_sure(void) {
    plat_lock();
    if (g.v.step == PAIR_SURE) g.v.step = PAIR_DONE, seal_wipe(&g.pair, sizeof g.pair);
    plat_unlock();
}
