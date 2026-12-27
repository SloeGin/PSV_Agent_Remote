#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "seal.h"

/* The sealed line to one paired computer, the remote's side (docs/remote-protocol.md):
 * fresh keys at every connection; nothing said before counts again. */

#define PID_BYTES 17 /* 16 hex digits */
#define LINE_HELLO_LEN (1 + 16 + SEAL_MAC)
/* What sealing adds to topic and body. */
#define LINE_EXTRA (1 + 8 + SEAL_NONCE + 2 + SEAL_TAG)

typedef struct {
    char pid[PID_BYTES];
    uint8_t key[SEAL_KEY];
    char out[32], in[32]; /* the topics at the broker */
    bool up, waiting;     /* keys agreed on; a hello waits for its answer */
    uint8_t word[16];
    uint8_t kr[SEAL_KEY], kh[SEAL_KEY];
    uint64_t sent, got;
    void (*random)(void *, size_t); /* only for the vectors */
} Line;

typedef enum { LINE_CALL, LINE_WELCOME, LINE_MESSAGE } LineKind;
typedef struct {
    LineKind kind;
    int64_t time;        /* LINE_WELCOME: the computer's clock */
    char topic[160];     /* LINE_MESSAGE */
    uint8_t *body;       /* malloc'd, NUL-terminated; the caller frees it */
    size_t len;
} LineMsg;

void line_init(Line *l, const char *pid, const uint8_t key[SEAL_KEY]);
void line_down(Line *l); /* the connection is gone */
void line_wipe(Line *l);
void line_hello(Line *l, uint8_t out[LINE_HELLO_LEN]);
/* False: not for us, changed, or said before. */
bool line_open(Line *l, const char *topic, const uint8_t *m, size_t len, LineMsg *out);
/* The length written, or -1: the line is not up, or it does not fit. */
int line_seal(Line *l, const char *topic, const void *body, size_t len, uint8_t *out, size_t cap);
