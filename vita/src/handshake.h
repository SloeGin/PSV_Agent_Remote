#pragma once

#include "pairs.h"

/* The words of a pairing (docs/remote-protocol.md), without the network they go through.
 * By a code: the code holds a secret and the mark of the computer's key. With digits: each side
 * is bound to its key before it sees the other's, so nobody in between can make the digits match. */

typedef struct {
    char id[PID_BYTES];
    uint8_t secret[16], mark[32];
    char name[64];
    Target b;
} PairCode;
typedef enum { CODE_OK, CODE_FOREIGN, CODE_NEWER, CODE_BROKEN } CodeResult;
CodeResult code_read(const char *text, PairCode *out);

typedef struct {
    SealPair mine;
    uint8_t line[32], offer[32], stored[32];
    char check[5], digits[7];
    char *said;      /* what we say of ourselves, JSON; malloc'd */
    uint8_t r[16];
} Handshake;

/* A new key, and what we say of ourselves. with_word: the way with digits. */
bool hs_begin(Handshake *h, const char *far, const char *name, bool with_word);
void hs_end(Handshake *h);

/* By a code. */
int hs_scan_hello(const Handshake *h, const PairCode *c, uint8_t *out, size_t cap);
bool hs_scan_answer(Handshake *h, const PairCode *c, const uint8_t *m, size_t len);

/* With digits: first the mark of what we will say, then, with theirs in hand, what we say. */
void hs_bind(const Handshake *h, uint8_t out[32]);
bool hs_digits_answer(Handshake *h, const uint8_t *m, size_t len);

/* What the computer gives when its person has said yes; and our word that we have kept it. */
bool hs_offer(const Handshake *h, const uint8_t *m, size_t len, int64_t now, Pair *out);
/* The computer's answer to it: it has stored the pairing as well. */
bool hs_done(const Handshake *h, const uint8_t *body, size_t len);
void hs_stored(const Handshake *h, uint8_t out[SEAL_MAC]);

/* A computer's answer to the search: { v, n, p }. */
bool near_read(const char *json, size_t len, char name[64], int *port);
