#include "links.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

#define CALLED_MS 1000   /* a hello at most so often when we are asked for one */
#define GONE_MS 3000     /* so long a computer has to answer when it is said to be gone */
#define AGAIN_MS 30000   /* and so often when nobody asks */
#define SWEEP_MS 5000    /* a computer tells of all its sessions at once */
#define CLOCK_S 60

static const char S[] = "claude/session/";

void links_init(Links *k, const Pairs *ps, bool desk, LinksSend send, LinksTell tell, void *ud) {
    memset(k, 0, sizeof *k);
    memcpy(k->far, ps->far, sizeof k->far);
    k->desk = desk;
    k->send = send;
    k->tell = tell;
    k->ud = ud;
    k->removed = k->moved = k->clocked = -1;
    for (int i = 0; i < ps->n; i++) {
        if (!target_same(&ps->p[i].b, &ps->p[ps->active].b)) continue;
        Link *l = &k->l[k->n++];
        l->pair = ps->p[i];
        line_init(&l->line, l->pair.pid, l->pair.key);
    }
}

static void unhold(Links *k, int i) {
    free(k->held[i].body);
    memmove(&k->held[i], &k->held[i + 1], sizeof k->held[0] * (size_t)(k->n_held - i - 1));
    k->n_held--;
}

void links_free(Links *k) {
    while (k->n_held) unhold(k, 0);
    seal_wipe(k, sizeof *k);
}

int links_count_topics(const Links *k) { return 2 * k->n; }
void links_topic(const Links *k, int i, char out[40]) {
    const Link *l = &k->l[i / 2];
    if (i % 2) snprintf(out, 40, "remote/%s/gone", l->pair.hub);
    else snprintf(out, 40, "%s", l->line.in);
}
void links_will(const Links *k, char out[40]) { snprintf(out, 40, "remote/%s/gone", k->far); }

/* ---------- to the computers ---------- */

static bool hello(Links *k, Link *l, uint64_t now) {
    uint8_t m[LINE_HELLO_LEN];
    line_hello(&l->line, m);
    l->hello_ms = now ? now : 1;
    return k->send(k->ud, l->line.out, m, sizeof m);
}

static bool say(Links *k, Link *l, const char *topic, const void *body, size_t len) {
    if (!l->line.up) return true;
    size_t cap = strlen(topic) + len + LINE_EXTRA;
    uint8_t *m = malloc(cap);
    int n = m ? line_seal(&l->line, topic, body, len, m, cap) : -1;
    bool ok = n < 0 || k->send(k->ud, l->line.out, m, (size_t)n);
    free(m);
    return ok;
}
static bool say_mode(Links *k, Link *l) { return say(k, l, "mode", k->desk ? "desk" : "sofa", 4); }

/* ---------- to the app ---------- */

static int session_of(const Links *k, const char *sid) {
    for (int i = 0; i < k->n_s; i++)
        if (!strcmp(k->s[i].sid, sid)) return i;
    return -1;
}
static void drop_requests(Links *k, int i) {
    char t[160];
    while (k->s[i].n_rids) {
        snprintf(t, sizeof t, "%s%s/request/%s", S, k->s[i].sid, k->s[i].rids[--k->s[i].n_rids]);
        k->tell(k->ud, t, (const uint8_t *)"", 0);
    }
}
static void forget_session(Links *k, int i) {
    k->s[i] = k->s[--k->n_s];
}
static void drop_session(Links *k, int i) {
    char t[160];
    drop_requests(k, i);
    snprintf(t, sizeof t, "%s%s/status", S, k->s[i].sid);
    forget_session(k, i);
    k->tell(k->ud, t, (const uint8_t *)"", 0);
}
static void drop_all(Links *k, int link) {
    for (int i = k->n_s - 1; i >= 0; i--)
        if (k->s[i].link == link) drop_session(k, i);
}
/* It cannot be answered: what it asked is void, and is asked anew when it is back. */
static void away(Links *k, int link) {
    Link *l = &k->l[link];
    line_down(&l->line);
    l->state = LINK_AWAY;
    l->sweep_ms = l->gone_ms = 0;
    for (int i = 0; i < k->n_s; i++)
        if (k->s[i].link == link) drop_requests(k, i);
}

/* "<sid>/<rest>" → sid; NULL when it is none. */
static const char *split(const char *s, char sid[64]) {
    const char *slash = strchr(s, '/');
    if (!slash || slash == s || slash - s >= 64) return NULL;
    memcpy(sid, s, (size_t)(slash - s));
    sid[slash - s] = 0;
    return slash + 1;
}

static bool id_of(const uint8_t *body, size_t len, char id[24]) {
    cJSON *o = cJSON_ParseWithLength((const char *)body, len);
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, "id");
    bool ok = cJSON_IsString(v) && strlen(v->valuestring) < 24;
    if (ok) strcpy(id, v->valuestring);
    cJSON_Delete(o);
    return ok;
}

static void on_session(Links *k, int link, const char *path, const LineMsg *m) {
    char sid[64], topic[180];
    const char *rest = split(path, sid);
    if (!rest) return;
    int i = session_of(k, sid);
    if (i >= 0 && k->s[i].link != link) return; /* somebody else's */
    if (i < 0) {
        if (!m->len || k->n_s == LINK_SESSIONS) return;
        i = k->n_s++;
        memset(&k->s[i], 0, sizeof k->s[i]);
        strcpy(k->s[i].sid, sid);
        k->s[i].link = link;
    }
    k->s[i].stale = false;
    if (!strncmp(rest, "request/", 8) && strlen(rest + 8) < 24) {
        const char *rid = rest + 8;
        int r = 0;
        while (r < k->s[i].n_rids && strcmp(k->s[i].rids[r], rid)) r++;
        if (!m->len && r < k->s[i].n_rids) {
            memmove(k->s[i].rids[r], k->s[i].rids[r + 1], sizeof k->s[i].rids[0] * (size_t)(k->s[i].n_rids - r - 1));
            k->s[i].n_rids--;
        } else if (m->len && r == k->s[i].n_rids) {
            if (r == LINK_REQUESTS) return;
            strcpy(k->s[i].rids[k->s[i].n_rids++], rid);
        }
    } else if (!strcmp(rest, "reply_state")) {
        char id[24];
        if (id_of(m->body, m->len, id))
            for (int h = k->n_held - 1; h >= 0; h--)
                if (!strcmp(k->held[h].sid, sid) && !strcmp(k->held[h].id, id)) unhold(k, h);
    } else if (!strcmp(rest, "status") && !m->len) {
        drop_session(k, i);
        return;
    }
    snprintf(topic, sizeof topic, "%s%s", S, path);
    k->tell(k->ud, topic, m->body, m->len);
}

static bool on_broker(Links *k, int link, const LineMsg *m) {
    static Target t; /* large */
    cJSON *o = cJSON_ParseWithLength((const char *)m->body, m->len);
    const cJSON *ca = cJSON_GetObjectItemCaseSensitive(o, "ca");
    bool ok = o && target_parse(cJSON_GetObjectItemCaseSensitive(o, "b"), cJSON_IsString(ca) ? ca->valuestring : NULL, &t) &&
              (t.how != HOW_CERT || t.ca[0]);
    cJSON_Delete(o);
    if (!ok) return true; /* without our word the computer knows that we did not come along */
    k->l[link].pair.b = t;
    k->moved = link;
    return say(k, &k->l[link], "broker", "", 0);
}

static bool on_message(Links *k, int link, const LineMsg *m) {
    Link *l = &k->l[link];
    if (!strcmp(m->topic, "busy")) {
        cJSON *o = cJSON_ParseWithLength((const char *)m->body, m->len);
        const cJSON *by = cJSON_GetObjectItemCaseSensitive(o, "by");
        l->by[0] = 0;
        if (cJSON_IsString(by)) utf8_copy(l->by, sizeof l->by, by->valuestring, strlen(by->valuestring));
        cJSON_Delete(o);
        bool ours = !l->by[0]; /* nobody else: the place has been given to us */
        l->state = ours ? LINK_HERE : LINK_BUSY;
        l->sweep_ms = 0;
        if (ours) return true;
        drop_all(k, link);
        return true;
    }
    if (!strcmp(m->topic, "removed")) {
        drop_all(k, link);
        away(k, link);
        k->removed = link;
        return true;
    }
    if (!strcmp(m->topic, "broker")) return on_broker(k, link, m);
    l->state = LINK_HERE;
    if (!strncmp(m->topic, "session/", 8)) on_session(k, link, m->topic + 8, m);
    return true;
}

/* It has answered our hello: everything it knows follows. */
static bool on_welcome(Links *k, int link, int64_t time, uint64_t now) {
    Link *l = &k->l[link];
    int64_t ahead = time - seal_clock(), off = ahead - l->pair.ahead;
    l->pair.ahead = ahead;
    if (off > CLOCK_S || off < -CLOCK_S) k->clocked = link;
    l->state = LINK_HERE;
    l->gone_ms = 0;
    l->sweep_ms = now + SWEEP_MS;
    for (int i = 0; i < k->n_s; i++)
        if (k->s[i].link == link) {
            drop_requests(k, i);
            k->s[i].stale = true;
        }
    bool ok = say_mode(k, l);
    for (int h = 0; ok && h < k->n_held; h++) {
        int i = session_of(k, k->held[h].sid);
        char t[160];
        if (i < 0 || k->s[i].link != link) continue;
        snprintf(t, sizeof t, "session/%s/reply", k->held[h].sid);
        ok = say(k, l, t, k->held[h].body, k->held[h].len);
    }
    return ok;
}

bool links_take(Links *k, const char *topic, const uint8_t *body, size_t len, uint64_t now) {
    for (int i = 0; i < k->n; i++) {
        Link *l = &k->l[i];
        char gone[40];
        snprintf(gone, sizeof gone, "remote/%s/gone", l->pair.hub);
        if (!strcmp(topic, gone)) {
            /* Not sealed: anybody can say it, and the last will of an old connection comes when the computer has long been back. */
            if (!l->line.up || l->gone_ms) return true;
            l->gone_ms = now + GONE_MS;
            if (now - l->hello_ms >= CALLED_MS) return hello(k, l, now);
            l->hello_ms = now - AGAIN_MS + CALLED_MS - (now - l->hello_ms);
            return true;
        }
        LineMsg m;
        if (!line_open(&l->line, topic, body, len, &m)) continue;
        if (m.kind == LINE_CALL) {
            if (now - l->hello_ms >= CALLED_MS || !l->hello_ms) return hello(k, l, now);
            l->hello_ms = now - AGAIN_MS + CALLED_MS - (now - l->hello_ms); /* the rest of the second, then */
            if (l->line.up) away(k, i);
            return true;
        }
        if (m.kind == LINE_WELCOME) return on_welcome(k, i, m.time, now);
        bool ok = on_message(k, i, &m);
        free(m.body);
        return ok;
    }
    return true;
}

bool links_connected(Links *k, uint64_t now) {
    bool ok = true;
    for (int i = 0; ok && i < k->n; i++) ok = hello(k, &k->l[i], now);
    return ok;
}

void links_disconnected(Links *k) {
    for (int i = 0; i < k->n; i++) away(k, i);
}

bool links_tick(Links *k, uint64_t now) {
    bool ok = true;
    for (int i = 0; ok && i < k->n; i++) {
        Link *l = &k->l[i];
        if (l->gone_ms && now >= l->gone_ms) away(k, i); /* it calls when it is back; we ask now and then */
        if ((!l->line.up || l->gone_ms) && now - l->hello_ms >= AGAIN_MS) ok = hello(k, l, now);
        if (!l->sweep_ms || now < l->sweep_ms) continue;
        l->sweep_ms = 0;
        for (int s = k->n_s - 1; s >= 0; s--)
            if (k->s[s].link == i && k->s[s].stale) drop_session(k, s);
    }
    return ok;
}

bool links_set_desk(Links *k, bool desk) {
    k->desk = desk;
    bool ok = true;
    for (int i = 0; ok && i < k->n; i++) ok = say_mode(k, &k->l[i]);
    return ok;
}

void links_voice_for(Links *k, const char *sid) { snprintf(k->voice_sid, sizeof k->voice_sid, "%s", sid); }

static void hold(Links *k, const char *sid, const uint8_t *body, size_t len) {
    char id[24];
    for (int h = k->n_held - 1; h >= 0; h--)
        if (!strcmp(k->held[h].sid, sid)) unhold(k, h); /* the newest counts */
    if (!len || !id_of(body, len, id)) return;
    uint8_t *copy = malloc(len);
    if (!copy) return;
    memcpy(copy, body, len);
    if (k->n_held == LINK_HELD) unhold(k, 0);
    int h = k->n_held++;
    snprintf(k->held[h].sid, sizeof k->held[h].sid, "%s", sid);
    strcpy(k->held[h].id, id);
    k->held[h].body = copy;
    k->held[h].len = len;
}

bool links_publish(Links *k, const char *topic, const uint8_t *body, size_t len) {
    char sid[64];
    const char *rest = NULL;
    if (!strncmp(topic, S, sizeof S - 1)) {
        rest = split(topic + sizeof S - 1, sid);
        if (!rest) return true;
        bool reply = !strcmp(rest, "reply");
        if (reply) hold(k, sid, body, len);
        /* taking away what the broker keeps has no meaning here, but for a session that shall go off the list */
        if (!len && strcmp(rest, "status")) return true;
    } else if (!strncmp(topic, "claude/voice/", 13)) {
        snprintf(sid, sizeof sid, "%s", k->voice_sid);
    } else {
        return true;
    }
    int i = session_of(k, sid);
    if (i < 0) return true;
    Link *l = &k->l[k->s[i].link];
    if (rest && !strcmp(rest, "status")) {
        drop_requests(k, i);
        forget_session(k, i);
    }
    return say(k, l, topic + 7, body, len);
}

void links_drop_all(Links *k) {
    while (k->n_s) drop_session(k, k->n_s - 1);
}

void links_leave(Links *k) {
    char t[40];
    links_will(k, t);
    k->send(k->ud, t, "", 0);
}
