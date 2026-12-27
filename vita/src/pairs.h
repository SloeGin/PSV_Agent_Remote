#pragma once

#include "line.h"
#include "target.h"

/* The computers this remote is paired with. */

#define MAX_PAIRS 8
#define PAIRS_PATH "ux0:data/psv_agent_remote/pairs.txt"

typedef struct {
    char pid[PID_BYTES], hub[PID_BYTES];
    uint8_t key[SEAL_KEY];
    char name[64];
    int64_t ahead; /* how much the computer's clock is ahead of ours, in s */
    Target b;
} Pair;

typedef struct {
    char far[PID_BYTES]; /* this device, the same for all computers */
    int active;          /* whose broker is used */
    int n;
    Pair p[MAX_PAIRS];
} Pairs;

void pairs_init(Pairs *ps); /* none, and a new name for this device */
/* { pid, hub, n, at, b, ca } as a computer offers it, now by our clock. */
bool pair_from_offer(const char *json, size_t len, const uint8_t key[SEAL_KEY], int64_t now, Pair *out);
/* A computer that is there already (the same hub) is replaced. False when there is no room. */
bool pairs_add(Pairs *ps, const Pair *p);
void pairs_remove(Pairs *ps, int i);
int pairs_find(const Pairs *ps, const char *pid);
/* A line that cannot be read is left out. False when there is no file. */
bool pairs_load(Pairs *ps, const char *path);
/* Written whole, then renamed. */
bool pairs_save(const Pairs *ps, const char *path);
