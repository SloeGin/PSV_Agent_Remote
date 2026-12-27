#include "target.h"

#include <string.h>

#include "seal.h"

static bool take(const cJSON *o, const char *k, char *out, size_t cap) {
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, k);
    out[0] = 0;
    if (!v) return true;
    if (!cJSON_IsString(v) || strlen(v->valuestring) >= cap) return false;
    strcpy(out, v->valuestring);
    return true;
}

bool target_parse(const cJSON *b, const char *ca, Target *t) {
    memset(t, 0, sizeof *t);
    const cJSON *hosts = cJSON_GetObjectItemCaseSensitive(b, "h"), *port = cJSON_GetObjectItemCaseSensitive(b, "p"),
                *how = cJSON_GetObjectItemCaseSensitive(b, "t"), *h;
    if (!cJSON_IsNumber(port) || port->valuedouble < 1 || port->valuedouble > 65535) return false;
    if (!cJSON_IsNumber(how) || how->valueint < HOW_PLAIN || how->valueint > HOW_PSK) return false;
    t->port = port->valueint;
    t->how = (How)how->valueint;
    if (!cJSON_IsArray(hosts)) return false;
    cJSON_ArrayForEach(h, hosts) {
        if (t->n_hosts == TARGET_HOSTS) break;
        if (!cJSON_IsString(h) || !h->valuestring[0] || strlen(h->valuestring) >= HOST_BYTES) return false;
        strcpy(t->host[t->n_hosts++], h->valuestring);
    }
    if (!t->n_hosts) return false;
    if (!take(b, "sn", t->name, sizeof t->name) || !take(b, "u", t->user, sizeof t->user) ||
        !take(b, "w", t->password, sizeof t->password))
        return false;
    if (t->how == HOW_PSK) {
        const cJSON *y = cJSON_GetObjectItemCaseSensitive(b, "y");
        if (!take(b, "i", t->psk.identity, sizeof t->psk.identity) || !t->psk.identity[0]) return false;
        if (!cJSON_IsString(y) || b64url_decode(y->valuestring, strlen(y->valuestring), t->psk.key, PSK_KEY_LEN) != PSK_KEY_LEN)
            return false;
    }
    if (ca && strlen(ca) >= sizeof t->ca) return false;
    if (ca && t->how == HOW_CERT) strcpy(t->ca, ca);
    return true;
}

cJSON *target_json(const Target *t) {
    cJSON *b = cJSON_CreateObject(), *h = cJSON_AddArrayToObject(b, "h");
    for (int i = 0; i < t->n_hosts; i++) cJSON_AddItemToArray(h, cJSON_CreateString(t->host[i]));
    cJSON_AddNumberToObject(b, "p", t->port);
    cJSON_AddNumberToObject(b, "t", t->how);
    if (t->name[0]) cJSON_AddStringToObject(b, "sn", t->name);
    if (t->user[0]) cJSON_AddStringToObject(b, "u", t->user);
    if (t->password[0]) cJSON_AddStringToObject(b, "w", t->password);
    if (t->how == HOW_PSK) {
        char y[2 * PSK_KEY_LEN];
        b64url_encode(t->psk.key, PSK_KEY_LEN, y, sizeof y);
        cJSON_AddStringToObject(b, "i", t->psk.identity);
        cJSON_AddStringToObject(b, "y", y);
        seal_wipe(y, sizeof y);
    }
    return b;
}

bool target_same(const Target *a, const Target *b) {
    if (a->port != b->port || a->how != b->how) return false;
    for (int i = 0; i < a->n_hosts; i++)
        for (int j = 0; j < b->n_hosts; j++)
            if (!strcmp(a->host[i], b->host[j])) return true;
    return false;
}
