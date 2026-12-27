#pragma once

#include "pairs.h"

/* Pairing with a computer, on a thread of its own; the app shows pairing_view and gives the keys.
 * Nothing is kept unless the app keeps what PAIR_KEEP or PAIR_SURE hold out to it. */

typedef enum {
    PAIR_OFF,
    PAIR_SCAN,   /* looking for a code in the pictures */
    PAIR_JOIN,   /* read one: reaching the computer */
    PAIR_CHECK,  /* the office asks its person; check is on both screens */
    PAIR_SEARCH, /* no camera: looking for a computer in this network */
    PAIR_DIGITS, /* digits are to be typed at the computer */
    PAIR_KEEP,   /* the office said yes: write it down, then pairing_kept */
    PAIR_SURE,   /* with digits: does the computer say it is paired? pairing_sure */
    PAIR_DONE,
    PAIR_FAILED
} PairStep;

typedef struct {
    PairStep step;
    bool camera;      /* there is one */
    char check[5];    /* PAIR_CHECK */
    char digits[7];   /* PAIR_DIGITS */
    char name[64];    /* the computer */
    const char *note; /* what went wrong, or what the camera saw; NULL */
} PairView;

bool pairing_open(const char *far, const char *name, bool camera);
void pairing_close(void); /* at any step; does not wait */
void pairing_stop(void);  /* the app ends: waits */
PairView pairing_view(void);

/* The camera's picture (640x480 ABGR); looked at a few times a second. */
void pairing_picture(const uint32_t *abgr);
/* PAIR_SCAN: use digits instead. PAIR_SEARCH, PAIR_DIGITS: not this computer, another one. */
void pairing_digits(void);
/* PAIR_KEEP, PAIR_SURE: the computer. False in any other step. */
bool pairing_offer(Pair *out);
void pairing_kept(bool ok);
/* The person's word; keeping it (or not) is the app's. */
void pairing_sure(void);
