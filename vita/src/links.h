#pragma once

#include "pairs.h"

/* The paired computers behind one connection to a broker. What they say is told on as the
 * messages of an unpaired one ("claude/session/…"), and what the app publishes goes to the
 * computer whose session it is for. Used by one thread. */

#define LINK_SESSIONS 32
#define LINK_REQUESTS 8
#define LINK_HELD 4

typedef enum { LINK_AWAY, LINK_HERE, LINK_BUSY } LinkState;

/* Publishes at the broker (QoS 1, not kept); false when the connection is gone. */
typedef bool (*LinksSend)(void *ud, const char *topic, const void *body, size_t len);
typedef void (*LinksTell)(void *ud, const char *topic, const uint8_t *body, size_t len);

typedef struct {
    Pair pair;
    Line line;
    LinkState state;
    char by[64];        /* LINK_BUSY: which remote is in use */
    uint64_t hello_ms;  /* the last one; 0: none */
    uint64_t gone_ms;   /* it is said to be gone: until then it can show that it is not; 0: nobody says so */
    uint64_t sweep_ms;  /* sessions it has not told of again go then; 0: nothing to do */
} Link;

typedef struct {
    Link l[MAX_PAIRS];
    int n;
    char far[PID_BYTES];
    bool desk;
    struct {
        char sid[64];
        int link;
        bool stale;
        char rids[LINK_REQUESTS][24];
        int n_rids;
    } s[LINK_SESSIONS];
    int n_s;
    /* A message to an agent until the computer has said that it has it. */
    struct {
        char sid[64], id[24];
        uint8_t *body;
        size_t len;
    } held[LINK_HELD];
    int n_held;
    char voice_sid[64];
    LinksSend send;
    LinksTell tell;
    void *ud;
    /* What the main thread is to do with the pairings; cleared by links_news. */
    int removed;        /* index of the pairing that is over, or -1 */
    int moved;          /* index of the pairing whose broker has changed (in l[].pair.b), or -1 */
    int clocked;        /* index of the pairing whose clock is another than noted, or -1 */
} Links;

/* Those of ps that are at the same broker as ps->p[ps->active]. */
void links_init(Links *k, const Pairs *ps, bool desk, LinksSend send, LinksTell tell, void *ud);
void links_free(Links *k);
int links_count_topics(const Links *k);
/* Two for each: what to subscribe to. */
void links_topic(const Links *k, int i, char out[40]);
/* What the broker says when we are gone (the last will, empty and not kept). */
void links_will(const Links *k, char out[40]);

bool links_connected(Links *k, uint64_t now);
void links_disconnected(Links *k);
/* False when the connection is gone. */
bool links_take(Links *k, const char *topic, const uint8_t *body, size_t len, uint64_t now);
bool links_tick(Links *k, uint64_t now);
bool links_set_desk(Links *k, bool desk);
/* The recording that begins now is for this session. */
void links_voice_for(Links *k, const char *sid);
/* topic: as for an unpaired computer. What cannot arrive any more is dropped. */
bool links_publish(Links *k, const char *topic, const uint8_t *body, size_t len);
/* Their sessions are not ours any more: tells the app. */
void links_drop_all(Links *k);
/* After everything is sent: we leave. */
void links_leave(Links *k);
