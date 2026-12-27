#pragma once

#include <stdbool.h>
#include <stdint.h>

/* What the network code needs of the system, so that it also runs on the computer it is tested on. */
void plat_net_init(void);
bool plat_net_up(void); /* there is a network to use */
/* Where to look for a computer in this network (network byte order), and the port. */
int plat_search(uint32_t to[2], int *port);
uint64_t plat_ms(void);
void plat_sleep(int ms);
void plat_lock(void);
void plat_unlock(void);
/* Threads by number (0…): one for the broker, one for pairing. */
#define PLAT_THREADS 2
bool plat_run(int thread, void (*fn)(void));
void plat_join(int thread);
