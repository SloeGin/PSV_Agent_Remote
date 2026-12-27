#include "net.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "links.h"
#include "mqtt_client.h"
#include "outbox.h"
#include "plat.h"
#include "protocol.h"
#include "psk.h"
#include "reconnect.h"

#define INBOX_CAP 256
#define CONNECT_KEEPALIVE_S 30

#define TOPIC_ONLINE "claude/psv/online"
#define TOPIC_MODE "claude/psv/mode"

static InMsg g_inbox[INBOX_CAP];
static int g_in_head, g_in_count;
static Outbox g_outbox;

static Broker g_brokers[MAX_BROKERS];
static int g_n_brokers, g_active;
static volatile int g_generation;
static volatile Mode g_mode;
static volatile int g_mode_dirty;
static volatile int g_online_dirty;
static volatile NetStatus g_status = NET_DOWN;
static volatile int g_connected_idx = -1;
static char g_broker_key[64]; /* broker_key() of the last broker we connected to */
static volatile NetError g_errors[MAX_BROKERS];
static volatile int g_running;

/* Paired computers: when there are any, only they count, and the brokers of config.txt are not used. */
static Pairs g_pairs;
static Links g_links;          /* of the net thread */
static MqttClient *g_client;   /* what g_links speaks through */
static NetLink g_shown[MAX_PAIRS]; /* what the app is told */
static int g_n_shown;
static char g_waits[LINK_SESSIONS][64]; /* sessions whose computer is not there */
static int g_n_waits;
static NetNews g_news;
static volatile int64_t g_ahead;


static void to_inbox(const char *topic, const uint8_t *payload, size_t len) {
    uint8_t *copy = malloc(len + 1);
    if (!copy) return;
    memcpy(copy, payload, len);
    copy[len] = '\0';
    plat_lock();
    if (g_in_count == INBOX_CAP) { /* drop the oldest */
        free(g_inbox[g_in_head].payload);
        g_in_head = (g_in_head + 1) % INBOX_CAP;
        g_in_count--;
    }
    InMsg *m = &g_inbox[(g_in_head + g_in_count) % INBOX_CAP];
    snprintf(m->topic, sizeof m->topic, "%s", topic);
    m->payload = copy;
    m->len = len;
    g_in_count++;
    plat_unlock();
}

static void on_message(const char *topic, const uint8_t *payload, size_t len, void *ud) {
    (void)ud;
    if (protocol_is_offline_flag(topic, payload, len)) g_online_dirty = 1; /* a stale will overwrote us: say online again */
    else to_inbox(topic, payload, len);
}

/* Caller holds the lock. */
static void drop_inbox(void) {
    while (g_in_count) {
        free(g_inbox[g_in_head].payload);
        g_in_head = (g_in_head + 1) % INBOX_CAP;
        g_in_count--;
    }
}

bool net_pop(InMsg *out) {
    plat_lock();
    bool ok = g_in_count > 0;
    if (ok) {
        *out = g_inbox[g_in_head];
        g_in_head = (g_in_head + 1) % INBOX_CAP;
        g_in_count--;
    }
    plat_unlock();
    return ok;
}

void net_publish(const char *topic, const void *payload, size_t len, int qos, int retain) {
    plat_lock();
    outbox_push(&g_outbox, topic, payload, len, qos, retain);
    plat_unlock();
}

/* Send what is queued and drop what the broker acknowledged; false if the connection failed.
 * The payload is copied out so the main thread can keep queueing while we send. */
static bool flush_outbox(MqttClient *c) {
    plat_lock();
    for (int i = g_outbox.count - 1; i >= 0; i--) {
        OutMsg *m = &g_outbox.q[i];
        if (m->sent && mqtt_acked(c, m->packet_id)) outbox_ack(&g_outbox, m->packet_id);
    }
    plat_unlock();
    for (;;) {
        plat_lock();
        const OutMsg *next = outbox_next_unsent(&g_outbox);
        OutMsg m;
        uint8_t *copy = NULL;
        if (next) {
            m = *next;
            copy = malloc(m.len ? m.len : 1);
            if (copy) memcpy(copy, m.payload, m.len);
        }
        plat_unlock();
        if (!next) return true;
        if (!copy) return true; /* out of memory: try again next poll */
        int id = mqtt_publish(c, m.topic, copy, m.len, m.qos, m.retain);
        free(copy);
        if (id < 0) return false; /* stays queued; resent after reconnect */
        plat_lock();
        outbox_mark_sent(&g_outbox, m.seq, (unsigned short)id);
        plat_unlock();
    }
}

static const char *mode_str(Mode m) { return m == MODE_DESK ? "desk" : "sofa"; }

/* Sleep up to ms, waking early when stopping or the broker list changes. */
static void nap(int ms, int generation) {
    for (int t = 0; t < ms && g_running && g_generation == generation; t += 100) plat_sleep(100);
}

/* A different broker: the old one's unread messages and unsent replies belong to sessions
 * that are gone (the app drops them too). */
static void note_broker(const char *key) {
    plat_lock();
    if (g_broker_key[0] && strcmp(g_broker_key, key)) {
        drop_inbox();
        outbox_free(&g_outbox);
        outbox_init(&g_outbox);
    }
    snprintf(g_broker_key, sizeof g_broker_key, "%s", key);
    outbox_requeue_all(&g_outbox); /* anything unacknowledged goes out again */
    plat_unlock();
}

static NetError why(const MqttClient *c) {
    switch (c ? mqtt_last_error(c) : MQTT_ERR_TLS) {
    case MQTT_ERR_KEY: return NETERR_KEY;
    case MQTT_ERR_TLS: return NETERR_TLS;
    case MQTT_ERR_LOGIN: return NETERR_LOGIN;
    case MQTT_ERR_CERT: return NETERR_CERT;
    case MQTT_ERR_DATES: return NETERR_DATES;
    default: return NETERR_UNREACHABLE;
    }
}

/* ---------- paired computers ---------- */

static bool links_send(void *ud, const char *topic, const void *body, size_t len) {
    (void)ud;
    return g_client && mqtt_publish(g_client, topic, body, len, 1, 0) >= 0;
}
static void links_tell(void *ud, const char *topic, const uint8_t *body, size_t len) {
    (void)ud;
    to_inbox(topic, body, len);
}
static void links_message(const char *topic, const uint8_t *body, size_t len, void *ud) {
    if (!links_take(&g_links, topic, body, len, plat_ms())) *(bool *)ud = false;
}

/* What the app is shown of the links, and what it has to write down. */
static void report(void) {
    plat_lock();
    g_n_shown = g_links.n;
    for (int i = 0; i < g_links.n; i++) {
        const Link *l = &g_links.l[i];
        memcpy(g_shown[i].pid, l->pair.pid, sizeof g_shown[i].pid);
        memcpy(g_shown[i].by, l->by, sizeof g_shown[i].by);
        g_shown[i].state = l->state;
    }
    g_n_waits = 0;
    for (int i = 0; i < g_links.n_s; i++)
        if (g_links.l[g_links.s[i].link].state != LINK_HERE) memcpy(g_waits[g_n_waits++], g_links.s[i].sid, sizeof g_waits[0]);
    int k = g_links.removed >= 0 ? g_links.removed : g_links.moved >= 0 ? g_links.moved : g_links.clocked;
    if (k >= 0 && !g_news.pid[0]) {
        const Link *l = &g_links.l[k];
        memcpy(g_news.pid, l->pair.pid, sizeof g_news.pid);
        g_news.removed = k == g_links.removed;
        g_news.moved = !g_news.removed && k == g_links.moved;
        g_news.ahead = l->pair.ahead;
        g_news.b = l->pair.b;
        int i = pairs_find(&g_pairs, l->pair.pid);
        if (i >= 0) g_pairs.p[i].ahead = l->pair.ahead; /* for the next certificate */
        *(g_news.removed ? &g_links.removed : g_news.moved ? &g_links.moved : &g_links.clocked) = -1;
    }
    plat_unlock();
}

/* The messages of the app, sealed for the computer they are for. What was sent is not kept here:
 * a reply waits in g_links for its computer's word, an answer is asked for again. */
static bool flush_links(void) {
    for (;;) {
        plat_lock();
        const OutMsg *next = outbox_next_unsent(&g_outbox);
        OutMsg m;
        uint8_t *copy = NULL;
        if (next) {
            m = *next;
            copy = malloc(m.len + 1);
            if (copy) memcpy(copy, m.payload, m.len), copy[m.len] = 0;
        }
        plat_unlock();
        if (!copy) return true;
        bool ok = true;
        if (!strcmp(m.topic, TOPIC_VOICE_FOR)) links_voice_for(&g_links, (const char *)copy);
        else ok = links_publish(&g_links, m.topic, copy, m.len);
        free(copy);
        plat_lock();
        outbox_mark_sent(&g_outbox, m.seq, 0);
        outbox_ack(&g_outbox, 0);
        plat_unlock();
        if (!ok) return false;
    }
}

/* One of the computer's addresses that answers; NULL if none does. */
static MqttClient *join(const Pair *p, const char *client_id, const char *will, NetError *err) {
    for (int h = 0; h < p->b.n_hosts; h++) {
        MqttClient *c = mqtt_create_for(&p->b, h, client_id, seal_clock() + p->ahead);
        if (c && mqtt_connect(c, will, "", 0, CONNECT_KEEPALIVE_S) == 0) {
            *err = NETERR_NONE;
            return c;
        }
        *err = why(c);
        mqtt_destroy(c);
        if (*err != NETERR_UNREACHABLE) return NULL;
    }
    return NULL;
}

/* How long the connection lasted in ms, or -1 when there was none. */
static int64_t paired_session(const char *client_id, int generation) {
    static Pairs ps; /* large */
    plat_lock();
    ps = g_pairs;
    plat_unlock();
    char will[40];
    snprintf(will, sizeof will, "remote/%s/gone", ps.far);
    /* All computers at the chosen broker; another broker only when the person switches to it. */
    NetError err = NETERR_UNREACHABLE;
    MqttClient *c = join(&ps.p[ps.active], client_id, will, &err);
    g_errors[ps.active] = err;
    if (!c) return -1;
    uint64_t start = plat_ms();
    char key[64];
    snprintf(key, sizeof key, "paired:%.40s:%d", ps.p[ps.active].b.host[0], ps.p[ps.active].b.port);
    note_broker(key);
    static int links_generation = -1;
    if (links_generation != generation) {
        links_drop_all(&g_links);
        links_free(&g_links);
        links_init(&g_links, &ps, g_mode == MODE_DESK, links_send, links_tell, NULL);
        links_generation = generation;
    }
    g_client = c;
    g_connected_idx = ps.active;
    g_mode_dirty = 0;
    g_links.desk = g_mode == MODE_DESK;
    bool ok = true;
    for (int i = 0; ok && i < links_count_topics(&g_links); i++) {
        char t[40];
        links_topic(&g_links, i, t);
        ok = mqtt_subscribe(c, t, 1) == 0;
    }
    ok = ok && links_connected(&g_links, plat_ms());
    if (ok) g_status = NET_UP;
    while (ok && g_running && g_generation == generation) {
        if (g_mode_dirty) {
            g_mode_dirty = 0;
            ok = links_set_desk(&g_links, g_mode == MODE_DESK);
        }
        ok = ok && mqtt_poll(c, 50, links_message, &ok) >= 0 && ok && links_tick(&g_links, plat_ms()) && flush_links();
        g_ahead = g_links.n ? g_links.l[0].pair.ahead : 0;
        report();
    }
    if (ok) { /* a clean DISCONNECT suppresses the will, so say it ourselves */
        links_leave(&g_links);
        mqtt_poll(c, 100, NULL, NULL);
    }
    links_disconnected(&g_links);
    report();
    g_client = NULL;
    mqtt_destroy(c);
    return (int64_t)(plat_ms() - start);
}

static void net_thread(void) {
    char client_id[16];
    uint8_t rnd[4];
    seal_random(rnd, sizeof rnd);
    snprintf(client_id, sizeof client_id, "psv-%02x%02x%02x%02x", rnd[0], rnd[1], rnd[2], rnd[3]);
    Reconnect policy;
    reconnect_init(&policy);
    while (g_running) {
        int generation = g_generation;
        if (!plat_net_up()) {
            g_status = NET_DOWN;
            nap(500, generation);
            continue;
        }
        plat_lock();
        bool paired = g_pairs.n > 0;
        plat_unlock();
        if (paired) {
            g_status = NET_CONNECTING;
            int64_t lasted = paired_session(client_id, generation);
            g_connected_idx = -1;
            g_status = NET_DOWN;
            if (g_running && g_generation == generation)
                nap((lasted < 0 ? reconnect_after_failure(&policy) : reconnect_after_session(&policy, (uint64_t)lasted)) * 1000, generation);
            continue;
        }
        plat_lock();
        Broker brokers[MAX_BROKERS];
        int n = g_n_brokers, start = g_active;
        memcpy(brokers, g_brokers, sizeof brokers);
        plat_unlock();

        MqttClient *c = NULL;
        int idx = -1;
        g_status = NET_CONNECTING;
        /* Re-read the key every round, so a newly copied psk.txt works without a restart. */
        Psk psk;
        bool have_psk = psk_load(PSK_PATH, &psk);
        int order[MAX_BROKERS];
        int tries = broker_try_order(brokers, n, start, order);
        for (int k = 0; k < tries && g_running && g_generation == generation; k++) {
            int i = order[k];
            if (brokers[i].tls && !have_psk) {
                g_errors[i] = NETERR_NO_KEY;
                continue;
            }
            c = brokers[i].tls ? mqtt_create_tls(brokers[i].host, brokers[i].port, client_id, &psk)
                               : mqtt_create(brokers[i].host, brokers[i].port, client_id);
            if (c && mqtt_connect(c, TOPIC_ONLINE, "0", 1, CONNECT_KEEPALIVE_S) == 0) {
                g_errors[i] = NETERR_NONE;
                idx = i;
                break;
            }
            g_errors[i] = why(c);
            mqtt_destroy(c);
            c = NULL;
        }
        psk_wipe(&psk);
        if (!c) {
            g_status = NET_DOWN;
            nap(reconnect_after_failure(&policy) * 1000, generation);
            continue;
        }

        uint64_t session_start = plat_ms();
        char key[64];
        broker_key(&brokers[idx], key);
        note_broker(key);
        g_connected_idx = idx; /* after the flush: what follows is this broker's */
        g_mode_dirty = 0;
        const char *mode = mode_str(g_mode);
        bool ok = mqtt_publish(c, TOPIC_ONLINE, "1", 1, 1, 1) >= 0;
        ok = ok && mqtt_publish(c, TOPIC_MODE, mode, strlen(mode), 1, 1) >= 0;
        on_message(NET_TOPIC_SUBSCRIBING, (const uint8_t *)"", 0, NULL);
        ok = ok && mqtt_subscribe(c, "claude/session/#", 0) == 0;
        ok = ok && mqtt_subscribe(c, TOPIC_ONLINE, 0) == 0;
        ok = ok && mqtt_subscribe(c, TOPIC_TRANSCRIBERS, 0) == 0;
        g_online_dirty = 0;
        if (ok) g_status = NET_UP;
        while (ok && g_running && g_generation == generation) {
            if (g_online_dirty) {
                g_online_dirty = 0;
                ok = mqtt_publish(c, TOPIC_ONLINE, "1", 1, 1, 1) >= 0;
            }
            if (g_mode_dirty) {
                g_mode_dirty = 0;
                mode = mode_str(g_mode);
                ok = mqtt_publish(c, TOPIC_MODE, mode, strlen(mode), 1, 1) >= 0;
            }
            ok = ok && mqtt_poll(c, 50, on_message, NULL) >= 0 && flush_outbox(c);
        }
        if (ok && !g_running) {
            /* A clean DISCONNECT suppresses the will, so say offline ourselves. */
            mqtt_publish(c, TOPIC_ONLINE, "0", 1, 1, 1);
            mqtt_poll(c, 100, NULL, NULL);
        }
        mqtt_destroy(c);
        g_connected_idx = -1;
        g_status = NET_DOWN;
        if (g_running && g_generation == generation) {
            uint64_t lasted = plat_ms() - session_start;
            nap(reconnect_after_session(&policy, lasted) * 1000, generation);
        }
    }
}

static void copy_brokers(const AppConfig *cfg) {
    plat_lock();
    memcpy(g_brokers, cfg->brokers, sizeof g_brokers);
    g_n_brokers = cfg->n_brokers;
    g_active = cfg->active < cfg->n_brokers ? cfg->active : 0;
    plat_unlock();
}

void net_start(const AppConfig *cfg, Mode initial_mode, const Pairs *pairs) {
    plat_net_init();
    outbox_init(&g_outbox);
    copy_brokers(cfg);
    g_pairs = *pairs;
    g_mode = initial_mode;
    g_running = 1;
    plat_run(0, net_thread);
}

void net_stop(void) {
    g_running = 0;
    plat_join(0);
    links_free(&g_links);
}

void net_set_pairs(const Pairs *pairs) {
    plat_lock();
    g_pairs = *pairs;
    memset(&g_news, 0, sizeof g_news);
    g_n_shown = g_n_waits = 0;
    g_ahead = 0;
    plat_unlock();
    for (int i = 0; i < MAX_BROKERS; i++) g_errors[i] = NETERR_NONE;
    g_generation++;
}

bool net_news(NetNews *out) {
    plat_lock();
    *out = g_news;
    memset(&g_news, 0, sizeof g_news);
    plat_unlock();
    return out->pid[0] != 0;
}

bool net_link(const char *pid, NetLink *out) {
    bool found = false;
    plat_lock();
    for (int i = 0; i < g_n_shown && !found; i++)
        if (!strcmp(g_shown[i].pid, pid)) *out = g_shown[i], found = true;
    plat_unlock();
    return found;
}

bool net_session_waits(const char *sid) {
    bool found = false;
    plat_lock();
    for (int i = 0; i < g_n_waits && !found; i++) found = !strcmp(g_waits[i], sid);
    plat_unlock();
    return found;
}

int64_t net_time(void) {
    int64_t t = seal_clock();
    return t ? t + g_ahead : 0;
}

void net_set_brokers(const AppConfig *cfg) {
    copy_brokers(cfg);
    for (int i = 0; i < MAX_BROKERS; i++) g_errors[i] = NETERR_NONE;
    g_generation++;
}

void net_set_mode(Mode mode) {
    g_mode = mode;
    g_mode_dirty = 1;
}

NetStatus net_status(void) { return g_status; }
int net_connected_index(void) { return g_connected_idx; }
NetError net_broker_error(int idx) { return idx >= 0 && idx < MAX_BROKERS ? g_errors[idx] : NETERR_NONE; }
