#include "handshake.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

static bool bytes(const cJSON *o, const char *k, uint8_t *out, size_t n) {
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, k);
    return cJSON_IsString(v) && b64url_decode(v->valuestring, strlen(v->valuestring), out, n) == (int)n;
}
static void add_bytes(cJSON *o, const char *k, const uint8_t *p, size_t n) {
    char s[128];
    b64url_encode(p, n, s, sizeof s);
    cJSON_AddStringToObject(o, k, s);
}
static void take_name(const cJSON *o, char out[64]) {
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(o, "n");
    out[0] = 0;
    if (cJSON_IsString(n)) utf8_copy(out, 64, n->valuestring, strlen(n->valuestring));
    if (!out[0]) strcpy(out, "Computer");
}

CodeResult code_read(const char *text, PairCode *c) {
    static char json[4096];
    memset(c, 0, sizeof *c);
    if (strncmp(text, "AR", 2) || !text[2] || !strchr("123456789", text[2]) || text[3] != '.') return CODE_FOREIGN;
    if (text[2] != '1') return CODE_NEWER;
    int n = b64url_decode(text + 4, strlen(text + 4), (uint8_t *)json, sizeof json - 1);
    if (n < 0) return CODE_BROKEN;
    cJSON *o = cJSON_ParseWithLength(json, (size_t)n);
    seal_wipe(json, sizeof json);
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, "v"), *id = cJSON_GetObjectItemCaseSensitive(o, "id");
    CodeResult r = CODE_BROKEN;
    if (cJSON_IsNumber(v) && v->valueint > 1) r = CODE_NEWER;
    else if (cJSON_IsString(id) && strlen(id->valuestring) == PID_BYTES - 1 &&
             strspn(id->valuestring, "0123456789abcdef") == PID_BYTES - 1 && bytes(o, "s", c->secret, sizeof c->secret) &&
             bytes(o, "k", c->mark, sizeof c->mark) &&
             target_parse(cJSON_GetObjectItemCaseSensitive(o, "b"), NULL, &c->b) &&
             (c->b.how != HOW_CERT || bytes(o, "f", c->b.pin, sizeof c->b.pin))) {
        c->b.pinned = c->b.how == HOW_CERT;
        strcpy(c->id, id->valuestring);
        take_name(o, c->name);
        r = CODE_OK;
    }
    cJSON_Delete(o);
    if (r != CODE_OK) seal_wipe(c, sizeof *c);
    return r;
}

bool hs_begin(Handshake *h, const char *far, const char *name, bool with_word) {
    memset(h, 0, sizeof *h);
    if (!seal_pair_new(&h->mine)) return false;
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "far", far);
    cJSON_AddStringToObject(o, "n", name);
    cJSON_AddStringToObject(o, "d", "vita");
    add_bytes(o, "k", h->mine.point, SEAL_POINT);
    if (with_word) {
        seal_random(h->r, sizeof h->r);
        add_bytes(o, "r", h->r, sizeof h->r);
    }
    h->said = cJSON_PrintUnformatted(o);
    cJSON_Delete(o);
    return h->said != NULL;
}

void hs_end(Handshake *h) {
    free(h->said);
    seal_wipe(h, sizeof *h);
}

static bool number(const uint8_t *secret, const uint8_t *salt, size_t n, const char *info, unsigned mod, int width, char *out) {
    uint8_t b[4];
    if (!seal_hkdf(salt, n, secret, 32, info, b, 4)) return false;
    uint32_t v = (uint32_t)b[0] << 24 | (uint32_t)b[1] << 16 | (uint32_t)b[2] << 8 | b[3];
    snprintf(out, (size_t)width + 1, "%0*u", width, (unsigned)(v % mod));
    return true;
}

/* Everything that both sides make of the one secret, each for one use. */
static bool derive(Handshake *h, const uint8_t theirs[SEAL_POINT], const uint8_t *salt, size_t salt_len) {
    uint8_t secret[32], all[32 + 2 * SEAL_POINT];
    size_t n = salt_len + 2 * SEAL_POINT;
    if (!seal_pair_shared(&h->mine, theirs, secret)) return false;
    memcpy(all, salt, salt_len);
    memcpy(all + salt_len, theirs, SEAL_POINT);
    memcpy(all + salt_len + SEAL_POINT, h->mine.point, SEAL_POINT);
    bool ok = seal_hkdf(all, n, secret, 32, "remote pair line", h->line, 32) &&
              seal_hkdf(all, n, secret, 32, "remote pair offer", h->offer, 32) &&
              seal_hkdf(all, n, secret, 32, "remote pair stored", h->stored, 32) &&
              number(secret, all, n, "remote pair check", 10000, 4, h->check) &&
              number(secret, all, n, "remote pair digits", 1000000, 6, h->digits);
    seal_wipe(secret, sizeof secret);
    return ok;
}

int hs_scan_hello(const Handshake *h, const PairCode *c, uint8_t *out, size_t cap) {
    size_t n = strlen(h->said);
    if (SEAL_MAC + n > cap) return -1;
    Part parts[] = {{"remote", 6}, {h->said, n}};
    if (!seal_hmac(c->secret, sizeof c->secret, parts, 2, out)) return -1;
    memcpy(out + SEAL_MAC, h->said, n);
    return (int)(SEAL_MAC + n);
}

bool hs_scan_answer(Handshake *h, const PairCode *c, const uint8_t *m, size_t len) {
    uint8_t mac[SEAL_MAC], theirs[SEAL_POINT], mark[32];
    if (len <= SEAL_MAC) return false;
    Part parts[] = {{"hub", 3}, {m + SEAL_MAC, len - SEAL_MAC}};
    if (!seal_hmac(c->secret, sizeof c->secret, parts, 2, mac) || !seal_same(mac, m, SEAL_MAC)) return false;
    cJSON *o = cJSON_ParseWithLength((const char *)m + SEAL_MAC, len - SEAL_MAC);
    bool ok = bytes(o, "k", theirs, sizeof theirs);
    cJSON_Delete(o);
    if (!ok) return false;
    seal_sha256(theirs, sizeof theirs, mark);
    return seal_same(mark, c->mark, sizeof mark) && derive(h, theirs, c->secret, sizeof c->secret);
}

void hs_bind(const Handshake *h, uint8_t out[32]) { seal_sha256(h->said, strlen(h->said), out); }

bool hs_digits_answer(Handshake *h, const uint8_t *m, size_t len) {
    uint8_t theirs[SEAL_POINT], salt[32];
    cJSON *o = cJSON_ParseWithLength((const char *)m, len);
    bool ok = bytes(o, "k", theirs, sizeof theirs) && bytes(o, "r", salt, 16);
    cJSON_Delete(o);
    memcpy(salt + 16, h->r, 16);
    return ok && derive(h, theirs, salt, sizeof salt);
}

bool hs_offer(const Handshake *h, const uint8_t *m, size_t len, int64_t now, Pair *out) {
    if (len <= SEAL_NONCE + SEAL_TAG) return false;
    size_t n = len - SEAL_NONCE - SEAL_TAG;
    uint8_t *text = malloc(n + 1);
    if (!text) return false;
    bool ok = seal_gcm_open(h->offer, m, NULL, 0, m + SEAL_NONCE, n, m + len - SEAL_TAG, text) &&
              pair_from_offer((const char *)text, n, h->line, now, out);
    seal_wipe(text, n);
    free(text);
    return ok;
}

void hs_stored(const Handshake *h, uint8_t out[SEAL_MAC]) {
    Part p = {"stored", 6};
    seal_hmac(h->stored, 32, &p, 1, out);
}

bool near_read(const char *json, size_t len, char name[64], int *port) {
    cJSON *o = cJSON_ParseWithLength(json, len);
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, "v"), *p = cJSON_GetObjectItemCaseSensitive(o, "p");
    bool ok = cJSON_IsNumber(v) && v->valueint == 1 && cJSON_IsNumber(p) && p->valuedouble >= 1 && p->valuedouble <= 65535;
    if (ok) {
        *port = p->valueint;
        take_name(o, name);
    }
    cJSON_Delete(o);
    return ok;
}

bool hs_done(const Handshake *h, const uint8_t *body, size_t len) {
    uint8_t mac[SEAL_MAC];
    Part p = {"done", 4};
    seal_hmac(h->stored, sizeof h->stored, &p, 1, mac);
    return len == sizeof mac && seal_same(mac, body, sizeof mac);
}
