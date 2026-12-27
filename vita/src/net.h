#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "config.h"
#include "links.h"

typedef enum { NET_DOWN, NET_CONNECTING, NET_UP } NetStatus;

/* Why a broker could not be used last time it was tried. */
typedef enum { NETERR_NONE, NETERR_UNREACHABLE, NETERR_KEY, NETERR_TLS, NETERR_NO_KEY, NETERR_LOGIN, NETERR_CERT, NETERR_DATES } NetError;

typedef struct {
    char topic[160];
    uint8_t *payload; /* malloc'd (NUL-terminated); caller frees */
    size_t len;
} InMsg;

/* Starts the network thread: it walks the broker list from cfg->active,
 * publishes online/mode on connect and subscribes to claude/session/#. */
void net_start(const AppConfig *cfg, Mode initial_mode, const Pairs *pairs);
void net_stop(void);

/* Restart the connection with a new broker list / active broker. */
void net_set_brokers(const AppConfig *cfg);

/* The paired computers. As soon as there is one, only they are listened to, sealed; the brokers
 * of the list are not used. net_connected_index and net_broker_error then count pairs. */
void net_set_pairs(const Pairs *pairs);

/* What a paired computer said about the pairing: the app writes it down. */
typedef struct {
    char pid[PID_BYTES];
    bool removed;  /* it does not know us any more */
    bool moved;    /* its broker is now b: net_set_pairs follows */
    int64_t ahead; /* its clock */
    Target b;
} NetNews;
bool net_news(NetNews *out);

typedef struct {
    char pid[PID_BYTES];
    LinkState state;
    char by[64];
} NetLink;
/* False: it is at another broker than the one in use. */
bool net_link(const char *pid, NetLink *out);

/* The computer of this session is not there now: what is sent to it waits. */
bool net_session_waits(const char *sid);

/* Seconds since 1970 by the paired computer's clock, else by ours. */
int64_t net_time(void);

/* Publish the session a recording is for on this before its pieces. */
#define TOPIC_VOICE_FOR "psv/voice_for"

/* Publish the mode now (if connected) and on every reconnect. */
void net_set_mode(Mode mode);

bool net_pop(InMsg *out);
/* Queued (empty) on every connect, before the subscriptions' retained messages. */
#define NET_TOPIC_SUBSCRIBING "psv/subscribing"
void net_publish(const char *topic, const void *payload, size_t len, int qos, int retain);

NetStatus net_status(void);
int net_connected_index(void);
/* Last failure of broker idx (NETERR_NONE once it connects or the list changes). */
NetError net_broker_error(int idx);
