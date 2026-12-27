/* The app's network code as a program for this computer. What the app would show goes out as
 * one JSON object a line; what a person would do comes in as one command a line:
 *   pub <topic> <body>   voice_for <sid>   sound <vid> <n> <bytes>   mode sofa|desk   quit
 *   use <number of the computer>
 *   pair scan|digits   look <file of 640x480 ABGR>   digits -   sure -   close -
 * Usage: remote_host <folder of pairs.txt> */
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "../src/net.h"
#include "../src/pairing.h"
#include "../src/plat.h"
#include "cJSON.h"

static Pairs g_pairs;
static char g_path[512];

static void out(cJSON *o) {
    char *s = cJSON_PrintUnformatted(o);
    puts(s);
    fflush(stdout);
    free(s);
    cJSON_Delete(o);
}
static void say(const char *k, const char *v) {
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, k, v);
    out(o);
}

static void show_state(void) {
    static char last[2048];
    static const char *const LINKS[] = {"away", "here", "busy"};
    static const char *const NETS[] = {"down", "connecting", "up"};
    static const char *const ERRS[] = {"", "unreachable", "key", "tls", "no-key", "login", "cert", "dates"};
    cJSON *o = cJSON_CreateObject(), *a = cJSON_AddArrayToObject(o, "links");
    cJSON_AddStringToObject(o, "net", net_status() == NET_CONNECTING ? NETS[0] : NETS[net_status()]);
    cJSON_AddStringToObject(o, "err", ERRS[net_broker_error(g_pairs.active)]);
    for (int i = 0; i < g_pairs.n; i++) {
        NetLink l;
        char t[160];
        if (!net_link(g_pairs.p[i].pid, &l)) snprintf(t, sizeof t, "elsewhere");
        else snprintf(t, sizeof t, "%s%s%s", LINKS[l.state], l.state == LINK_BUSY ? ":" : "", l.state == LINK_BUSY ? l.by : "");
        cJSON_AddItemToArray(a, cJSON_CreateString(t));
    }
    char *s = cJSON_PrintUnformatted(o);
    if (strcmp(s, last)) puts(s), fflush(stdout), snprintf(last, sizeof last, "%s", s);
    free(s);
    cJSON_Delete(o);
}

static void take_news(void) {
    static NetNews n;
    if (!net_news(&n)) return;
    int i = pairs_find(&g_pairs, n.pid);
    if (i < 0) return;
    if (n.removed) pairs_remove(&g_pairs, i);
    else {
        g_pairs.p[i].ahead = n.ahead;
        if (n.moved) g_pairs.p[i].b = n.b;
    }
    pairs_save(&g_pairs, g_path);
    say("news", n.removed ? "removed" : n.moved ? "moved" : "clock");
    if (n.removed || n.moved) net_set_pairs(&g_pairs);
}

static uint32_t g_pic[640 * 480];
static bool g_looking;

static bool keep(void) {
    static Pair p;
    if (!pairing_offer(&p) || !pairs_add(&g_pairs, &p)) return false;
    g_pairs.active = pairs_find(&g_pairs, p.pid);
    if (!pairs_save(&g_pairs, g_path)) return false;
    net_set_pairs(&g_pairs);
    return true;
}
static void show_pairing(void) {
    static PairView last;
    static const char *const STEPS[] = {"off", "scan", "join", "check", "search", "digits", "keep", "sure", "done", "failed"};
    PairView v = pairing_view();
    if (g_looking) pairing_picture(g_pic);
    if (v.step != last.step || v.note != last.note) {
        cJSON *o = cJSON_CreateObject();
        cJSON_AddStringToObject(o, "step", STEPS[v.step]);
        cJSON_AddStringToObject(o, "name", v.name);
        cJSON_AddStringToObject(o, "check", v.check);
        cJSON_AddStringToObject(o, "digits", v.digits);
        cJSON_AddStringToObject(o, "note", v.note ? v.note : "");
        out(o);
    }
    last = v;
    if (v.step == PAIR_KEEP) pairing_kept(keep());
}

static bool command(char *line) {
    char *a = strchr(line, ' ');
    if (a) *a++ = 0;
    if (!strcmp(line, "quit")) return false;
    if (!a) return true;
    if (!strcmp(line, "pair")) g_looking = false, pairing_open(g_pairs.far, "PS Vita", !strcmp(a, "scan"));
    if (!strcmp(line, "look")) {
        FILE *f = fopen(a, "rb");
        g_looking = f && fread(g_pic, sizeof g_pic, 1, f) == 1;
        if (f) fclose(f);
    }
    if (!strcmp(line, "digits")) pairing_digits();
    if (!strcmp(line, "sure") && keep()) pairing_sure();
    if (!strcmp(line, "close")) pairing_close();
    if (!strcmp(line, "use") && atoi(a) >= 0 && atoi(a) < g_pairs.n) g_pairs.active = atoi(a), net_set_pairs(&g_pairs);
    if (!strcmp(line, "mode")) net_set_mode(!strcmp(a, "desk") ? MODE_DESK : MODE_SOFA);
    if (!strcmp(line, "voice_for")) net_publish(TOPIC_VOICE_FOR, a, strlen(a), 0, 0);
    if (!strcmp(line, "pub")) {
        char *b = strchr(a, ' ');
        if (b) *b++ = 0;
        net_publish(a, b ? b : "", b ? strlen(b) : 0, 1, 0);
    }
    if (!strcmp(line, "sound")) {
        char vid[24], topic[96];
        int n = 0, len = 0;
        if (sscanf(a, "%23s %d %d", vid, &n, &len) != 3 || len <= 0) return true;
        snprintf(topic, sizeof topic, "claude/voice/%s/%d", vid, n);
        void *b = calloc(1, (size_t)len);
        net_publish(topic, b, (size_t)len, 0, 0);
        free(b);
    }
    return true;
}

int main(int argc, char **argv) {
    static AppConfig cfg;
    static char in[2 * 1024 * 1024];
    size_t have = 0;
    if (argc < 2) return 2;
    signal(SIGPIPE, SIG_IGN);
    snprintf(g_path, sizeof g_path, "%s/pairs.txt", argv[1]);
    config_defaults(&cfg);
    strcpy(cfg.brokers[0].host, "127.0.0.1"); /* nothing answers there */
    cfg.brokers[0].port = 1;
    pairs_load(&g_pairs, g_path);
    say("far", g_pairs.far);
    net_start(&cfg, MODE_SOFA, &g_pairs);
    fcntl(0, F_SETFL, fcntl(0, F_GETFL) | O_NONBLOCK);
    for (bool on = true; on;) {
        InMsg m;
        while (net_pop(&m)) {
            cJSON *o = cJSON_CreateObject();
            cJSON_AddStringToObject(o, "topic", m.topic);
            cJSON_AddStringToObject(o, "body", (const char *)m.payload);
            out(o);
            free(m.payload);
        }
        take_news();
        show_state();
        show_pairing();
        ssize_t n = read(0, in + have, sizeof in - have - 1);
        if (n == 0) break;
        if (n > 0) have += (size_t)n;
        char *nl;
        while (on && (nl = memchr(in, '\n', have))) {
            *nl = 0;
            on = command(in);
            have -= (size_t)(nl + 1 - in);
            memmove(in, nl + 1, have);
        }
        plat_sleep(5);
    }
    pairing_stop();
    net_stop();
    return 0;
}
