#include "line.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { M_CALL = 1, M_HELLO = 2, M_WELCOME = 3, M_SEALED = 4 };
#define WORD 16
#define HEAD 9
#define WELCOME_LEN (1 + WORD + 8 + SEAL_MAC)

static void put_u64(uint8_t *p, uint64_t v) {
    for (int i = 7; i >= 0; i--, v >>= 8) p[i] = (uint8_t)v;
}
static uint64_t get_u64(const uint8_t *p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; i++) v = v << 8 | p[i];
    return v;
}

void line_init(Line *l, const char *pid, const uint8_t key[SEAL_KEY]) {
    memset(l, 0, sizeof *l);
    snprintf(l->pid, sizeof l->pid, "%s", pid);
    memcpy(l->key, key, SEAL_KEY);
    snprintf(l->out, sizeof l->out, "remote/%s/r", l->pid);
    snprintf(l->in, sizeof l->in, "remote/%s/h", l->pid);
    l->random = seal_random;
}

void line_down(Line *l) {
    l->up = l->waiting = false;
    l->sent = l->got = 0;
    seal_wipe(l->kr, sizeof l->kr);
    seal_wipe(l->kh, sizeof l->kh);
}

void line_wipe(Line *l) { seal_wipe(l, sizeof *l); }

void line_hello(Line *l, uint8_t out[LINE_HELLO_LEN]) {
    l->random(l->word, WORD);
    l->waiting = true;
    out[0] = M_HELLO;
    memcpy(out + 1, l->word, WORD);
    Part parts[] = {{"hello", 5}, {l->pid, strlen(l->pid)}, {l->word, WORD}};
    seal_hmac(l->key, SEAL_KEY, parts, 3, out + 1 + WORD);
}

static bool open_welcome(Line *l, const uint8_t *m, size_t len, LineMsg *out) {
    if (!l->waiting || len != WELCOME_LEN) return false;
    const uint8_t *h = m + 1, *time = h + WORD;
    uint8_t mac[SEAL_MAC], both[2 * WORD];
    Part parts[] = {{"welcome", 7}, {l->pid, strlen(l->pid)}, {l->word, WORD}, {h, WORD}, {time, 8}};
    if (!seal_hmac(l->key, SEAL_KEY, parts, 5, mac) || !seal_same(mac, time + 8, SEAL_MAC)) return false;
    memcpy(both, l->word, WORD);
    memcpy(both + WORD, h, WORD);
    line_down(l);
    if (!seal_hkdf(both, sizeof both, l->key, SEAL_KEY, "remote v1 r", l->kr, SEAL_KEY) ||
        !seal_hkdf(both, sizeof both, l->key, SEAL_KEY, "remote v1 h", l->kh, SEAL_KEY))
        return false;
    l->up = true;
    out->kind = LINE_WELCOME;
    out->time = (int64_t)get_u64(time);
    return true;
}

/* The topic at the broker and the head are bound to what is sealed. */
static size_t bind(const char *topic, const uint8_t head[HEAD], uint8_t aad[32 + HEAD]) {
    size_t n = strlen(topic);
    memcpy(aad, topic, n);
    memcpy(aad + n, head, HEAD);
    return n + HEAD;
}

static bool open_sealed(Line *l, const uint8_t *m, size_t len, LineMsg *out) {
    if (!l->up || len < LINE_EXTRA) return false;
    uint8_t aad[32 + HEAD];
    size_t aad_len = bind(l->in, m, aad), n = len - HEAD - SEAL_NONCE - SEAL_TAG;
    uint8_t *text = malloc(n + 1);
    if (!text) return false;
    uint64_t count = get_u64(m + 1);
    bool ok = seal_gcm_open(l->kh, m + HEAD, aad, aad_len, m + HEAD + SEAL_NONCE, n, m + len - SEAL_TAG, text) &&
              count > l->got;
    size_t t = ok ? (size_t)text[0] << 8 | text[1] : 0;
    if (ok) l->got = count;
    if (!ok || 2 + t > n || t >= sizeof out->topic || memchr(text + 2, 0, t)) {
        free(text);
        return false;
    }
    out->kind = LINE_MESSAGE;
    memcpy(out->topic, text + 2, t);
    out->topic[t] = 0;
    out->len = n - 2 - t;
    memmove(text, text + 2 + t, out->len);
    text[out->len] = 0;
    out->body = text;
    return true;
}

bool line_open(Line *l, const char *topic, const uint8_t *m, size_t len, LineMsg *out) {
    memset(out, 0, sizeof *out);
    if (len == 0 || strcmp(topic, l->in)) return false;
    if (m[0] == M_CALL && len == 1) {
        out->kind = LINE_CALL;
        return true;
    }
    if (m[0] == M_WELCOME) return open_welcome(l, m, len, out);
    if (m[0] == M_SEALED) return open_sealed(l, m, len, out);
    return false;
}

int line_seal(Line *l, const char *topic, const void *body, size_t len, uint8_t *out, size_t cap) {
    size_t t = strlen(topic), n = 2 + t + len, all = len + t + LINE_EXTRA;
    if (!l->up || t > 0xFFFF || all > cap) return -1;
    uint8_t *text = malloc(n), aad[32 + HEAD];
    if (!text) return -1;
    text[0] = (uint8_t)(t >> 8);
    text[1] = (uint8_t)t;
    memcpy(text + 2, topic, t);
    if (len) memcpy(text + 2 + t, body, len);
    out[0] = M_SEALED;
    put_u64(out + 1, l->sent + 1);
    l->random(out + HEAD, SEAL_NONCE);
    size_t aad_len = bind(l->out, out, aad);
    bool ok = seal_gcm(l->kr, out + HEAD, aad, aad_len, text, n, out + HEAD + SEAL_NONCE, out + all - SEAL_TAG);
    seal_wipe(text, n);
    free(text);
    if (!ok) return -1;
    l->sent++;
    return (int)all;
}
