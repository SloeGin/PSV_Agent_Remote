#include "plat.h"

#include <psp2/kernel/processmgr.h>
#include <psp2/kernel/threadmgr.h>
#include <psp2/net/net.h>
#include <psp2/net/netctl.h>
#include <psp2/sysmodule.h>
#include <string.h>

#define NET_MEM_SIZE (1 * 1024 * 1024)
#define STACK 0x20000 /* a certificate's handshake runs on it */

static SceKernelLwMutexWork g_lock;
static uint8_t g_net_mem[NET_MEM_SIZE];
static SceUID g_thread[PLAT_THREADS] = {-1, -1};

void plat_net_init(void) {
    sceKernelCreateLwMutex(&g_lock, "net_lock", 0, 0, NULL);
    sceSysmoduleLoadModule(SCE_SYSMODULE_NET);
    SceNetInitParam param = {g_net_mem, sizeof g_net_mem, 0};
    sceNetInit(&param);
    sceNetCtlInit();
}

bool plat_net_up(void) {
    int state = 0;
    return sceNetCtlInetGetState(&state) >= 0 && state == SCE_NETCTL_STATE_CONNECTED;
}

int plat_search(uint32_t to[2], int *port) {
    SceNetCtlInfo ip, mask;
    *port = 47800;
    to[0] = 0xFFFFFFFF;
    if (sceNetCtlInetGetInfo(SCE_NETCTL_INFO_GET_IP_ADDRESS, &ip) < 0 ||
        sceNetCtlInetGetInfo(SCE_NETCTL_INFO_GET_NETMASK, &mask) < 0)
        return 1;
    uint32_t a = 0, m = 0;
    if (sceNetInetPton(SCE_NET_AF_INET, ip.ip_address, &a) <= 0 || sceNetInetPton(SCE_NET_AF_INET, mask.netmask, &m) <= 0) return 1;
    to[1] = a | ~m; /* some networks only pass this one on */
    return 2;
}

uint64_t plat_ms(void) { return sceKernelGetProcessTimeWide() / 1000; }
void plat_sleep(int ms) { sceKernelDelayThread((SceUInt)ms * 1000); }
void plat_lock(void) { sceKernelLockLwMutex(&g_lock, 1, NULL); }
void plat_unlock(void) { sceKernelUnlockLwMutex(&g_lock, 1); }

static int start(SceSize args, void *argp) {
    (void)args;
    void (*fn)(void);
    memcpy(&fn, argp, sizeof fn);
    fn();
    return 0;
}

bool plat_run(int thread, void (*fn)(void)) {
    plat_join(thread);
    SceUID id = sceKernelCreateThread(thread ? "pairing" : "net", start, 0x10000100, STACK, 0, 0, NULL);
    if (id < 0) return false;
    g_thread[thread] = id;
    return sceKernelStartThread(id, sizeof fn, &fn) >= 0;
}

void plat_join(int thread) {
    if (g_thread[thread] < 0) return;
    sceKernelWaitThreadEnd(g_thread[thread], NULL, NULL);
    sceKernelDeleteThread(g_thread[thread]);
    g_thread[thread] = -1;
}
