#include "pairs.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

#ifdef __vita__
#include <psp2/io/fcntl.h>
#endif

/* One computer with its certificate, as JSON. */
#define LINE_BYTES 16384

static bool is_id(const char *s) {
    for (int i = 0; i < PID_BYTES - 1; i++)
        if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return false;
    return s[PID_BYTES - 1] == 0;
}
static bool take_id(const cJSON *o, const char *k, char out[PID_BYTES]) {
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, k);
    if (!cJSON_IsString(v) || !is_id(v->valuestring)) return false;
    strcpy(out, v->valuestring);
    return true;
}
static void new_id(char out[PID_BYTES]) {
    uint8_t b[8];
    seal_random(b, sizeof b);
    for (int i = 0; i < 8; i++) snprintf(out + 2 * i, 3, "%02x", b[i]);
}

void pairs_init(Pairs *ps) {
    memset(ps, 0, sizeof *ps);
    new_id(ps->far);
}

/* What an offer and a line of the file have in common. */
static bool read_pair(const cJSON *o, Pair *p) {
    memset(p, 0, sizeof *p);
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(o, "n"), *ca = cJSON_GetObjectItemCaseSensitive(o, "ca");
    if (!cJSON_IsObject(o) || !take_id(o, "pid", p->pid) || !take_id(o, "hub", p->hub)) return false;
    if (cJSON_IsString(n)) utf8_copy(p->name, sizeof p->name, n->valuestring, strlen(n->valuestring));
    if (!p->name[0]) strcpy(p->name, "Computer");
    if (!target_parse(cJSON_GetObjectItemCaseSensitive(o, "b"), cJSON_IsString(ca) ? ca->valuestring : NULL, &p->b)) return false;
    return p->b.how != HOW_CERT || p->b.ca[0];
}

bool pair_from_offer(const char *json, size_t len, const uint8_t key[SEAL_KEY], int64_t now, Pair *out) {
    cJSON *o = cJSON_ParseWithLength(json, len);
    bool ok = o && read_pair(o, out);
    const cJSON *at = cJSON_GetObjectItemCaseSensitive(o, "at");
    if (ok) {
        memcpy(out->key, key, SEAL_KEY);
        out->ahead = cJSON_IsNumber(at) ? (int64_t)at->valuedouble - now : 0;
    }
    cJSON_Delete(o);
    return ok;
}

bool pairs_add(Pairs *ps, const Pair *p) {
    int i = 0;
    while (i < ps->n && strcmp(ps->p[i].hub, p->hub)) i++;
    if (i == MAX_PAIRS) return false;
    ps->p[i] = *p;
    if (i == ps->n) ps->n++;
    ps->active = i;
    return true;
}

void pairs_remove(Pairs *ps, int i) {
    if (i < 0 || i >= ps->n) return;
    if (ps->active == i) /* stay at the broker as long as another computer is there */
        for (int j = 0; j < ps->n; j++)
            if (j != i && target_same(&ps->p[j].b, &ps->p[i].b)) {
                ps->active = j;
                break;
            }
    memmove(&ps->p[i], &ps->p[i + 1], sizeof(Pair) * (size_t)(ps->n - i - 1));
    seal_wipe(&ps->p[--ps->n], sizeof(Pair));
    if (ps->active > i || ps->active >= ps->n) ps->active = ps->active > 0 ? ps->active - 1 : 0;
}

int pairs_find(const Pairs *ps, const char *pid) {
    for (int i = 0; i < ps->n; i++)
        if (!strcmp(ps->p[i].pid, pid)) return i;
    return -1;
}

bool pairs_load(Pairs *ps, const char *path) {
    pairs_init(ps);
    FILE *f = fopen(path, "rb");
    char *line = f ? malloc(LINE_BYTES) : NULL, active[PID_BYTES] = "";
    while (line && fgets(line, LINE_BYTES, f)) {
        cJSON *o = cJSON_Parse(line);
        const cJSON *k = cJSON_GetObjectItemCaseSensitive(o, "k"), *a = cJSON_GetObjectItemCaseSensitive(o, "a");
        if (take_id(o, "far", ps->far)) {
            take_id(o, "active", active);
        } else if (ps->n < MAX_PAIRS && read_pair(o, &ps->p[ps->n]) && cJSON_IsString(k) &&
                   b64url_decode(k->valuestring, strlen(k->valuestring), ps->p[ps->n].key, SEAL_KEY) == SEAL_KEY) {
            ps->p[ps->n++].ahead = cJSON_IsNumber(a) ? (int64_t)a->valuedouble : 0;
        }
        cJSON_Delete(o);
    }
    if (line) seal_wipe(line, LINE_BYTES);
    free(line);
    if (f) fclose(f);
    int i = pairs_find(ps, active);
    ps->active = i < 0 ? 0 : i;
    return f != NULL;
}

static bool put(FILE *f, cJSON *o) {
    char *s = cJSON_PrintUnformatted(o);
    bool ok = s && fputs(s, f) >= 0 && fputc('\n', f) >= 0;
    if (s) seal_wipe(s, strlen(s));
    cJSON_free(s);
    cJSON_Delete(o);
    return ok;
}

bool pairs_save(const Pairs *ps, const char *path) {
    char tmp[256];
    snprintf(tmp, sizeof tmp, "%s.new", path);
    FILE *f = fopen(tmp, "wb");
    if (!f) return false;
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "far", ps->far);
    if (ps->n) cJSON_AddStringToObject(o, "active", ps->p[ps->active].pid);
    bool ok = put(f, o);
    for (int i = 0; ok && i < ps->n; i++) {
        const Pair *p = &ps->p[i];
        char k[2 * SEAL_KEY];
        b64url_encode(p->key, SEAL_KEY, k, sizeof k);
        o = cJSON_CreateObject();
        cJSON_AddStringToObject(o, "pid", p->pid);
        cJSON_AddStringToObject(o, "hub", p->hub);
        cJSON_AddStringToObject(o, "k", k);
        cJSON_AddStringToObject(o, "n", p->name);
        cJSON_AddNumberToObject(o, "a", (double)p->ahead);
        cJSON_AddItemToObject(o, "b", target_json(&p->b));
        if (p->b.ca[0]) cJSON_AddStringToObject(o, "ca", p->b.ca);
        ok = put(f, o);
        seal_wipe(k, sizeof k);
    }
    ok = fclose(f) == 0 && ok;
    if (ok) {
#ifdef __vita__
        sceIoRemove(path); /* its rename does not replace; the new file is whole by now */
        ok = sceIoRename(tmp, path) >= 0;
#else
        ok = rename(tmp, path) == 0;
#endif
    }
    if (!ok) remove(tmp);
    return ok;
}
