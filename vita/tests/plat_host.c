#include <arpa/inet.h>
#include <pthread.h>
#include <stdlib.h>
#include <time.h>

#include "../src/plat.h"

static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_t g_thread[PLAT_THREADS];
static bool g_on[PLAT_THREADS];

void plat_net_init(void) {}
bool plat_net_up(void) { return true; }
int plat_search(uint32_t to[2], int *port) {
    const char *p = getenv("SEARCH_PORT");
    *port = p ? atoi(p) : 1;
    to[0] = inet_addr("127.0.0.1");
    return 1;
}
uint64_t plat_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000 + (uint64_t)ts.tv_nsec / 1000000;
}
void plat_sleep(int ms) {
    struct timespec ts = {ms / 1000, (long)(ms % 1000) * 1000000};
    nanosleep(&ts, NULL);
}
void plat_lock(void) { pthread_mutex_lock(&g_lock); }
void plat_unlock(void) { pthread_mutex_unlock(&g_lock); }
static void *run(void *fn) {
    ((void (*)(void))fn)();
    return NULL;
}
bool plat_run(int thread, void (*fn)(void)) {
    plat_join(thread);
    g_on[thread] = pthread_create(&g_thread[thread], NULL, run, (void *)fn) == 0;
    return g_on[thread];
}
void plat_join(int thread) {
    if (g_on[thread]) pthread_join(g_thread[thread], NULL);
    g_on[thread] = false;
}
