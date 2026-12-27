#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "cJSON.h"
#include "psk.h"

/* How a paired computer's broker is reached. */

#define TARGET_HOSTS 3
#define HOST_BYTES 254
#define LOGIN_BYTES 512
#define CA_BYTES 6144

typedef enum { HOW_PLAIN = 0, HOW_CERT = 1, HOW_PSK = 2 } How;

typedef struct Target {
    char host[TARGET_HOSTS][HOST_BYTES]; /* tried in this order */
    int n_hosts;
    int port;
    How how;
    char name[HOST_BYTES]; /* what its certificate is for, when that is not the host */
    char user[LOGIN_BYTES], password[LOGIN_BYTES];
    Psk psk;               /* HOW_PSK */
    char ca[CA_BYTES];     /* HOW_CERT: the authority, PEM */
    bool pinned;           /* HOW_CERT, only while pairing: this key and no authority */
    uint8_t pin[32];
} Target;

/* { h: [hosts], p: port, t: how, sn, u, w, i, y } of a code or an offer; ca separately (may be NULL).
 * False when something needed is missing, too long, or of an unknown kind: never less safe than meant. */
bool target_parse(const cJSON *b, const char *ca, Target *out);
cJSON *target_json(const Target *t);
/* The same broker, whoever's login it is. */
bool target_same(const Target *a, const Target *b);
