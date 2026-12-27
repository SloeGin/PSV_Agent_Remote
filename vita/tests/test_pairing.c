#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../src/handshake.h"
#include "test.h"

#define FAR "ffffffffffffffff"
#define ID "0123456789abcdef"

static char g_text[4096];
static const char *code_of(const char *json) {
    strcpy(g_text, "AR1.");
    b64url_encode((const uint8_t *)json, strlen(json), g_text + 4, sizeof g_text - 4);
    return g_text;
}
static uint8_t S[16] = {7};

/* The computer's side, as the document has it. */
typedef struct {
    SealPair k;
    uint8_t r[16], line[32], offer[32], stored[32];
    char check[5], digits[7];
} Hub;
static cJSON *key_json(const Hub *h) {
    char s[128];
    cJSON *o = cJSON_CreateObject();
    b64url_encode(h->k.point, 65, s, sizeof s);
    cJSON_AddStringToObject(o, "k", s);
    return o;
}
static void hub_derive(Hub *h, const uint8_t *salt, size_t n, const char *said) {
    uint8_t theirs[65], z[32], all[200], b[4];
    cJSON *o = cJSON_Parse(said);
    const char *k = cJSON_GetObjectItem(o, "k")->valuestring;
    CHECK(b64url_decode(k, strlen(k), theirs, 65) == 65 && seal_pair_shared(&h->k, theirs, z));
    cJSON_Delete(o);
    memcpy(all, salt, n), memcpy(all + n, h->k.point, 65), memcpy(all + n + 65, theirs, 65);
    n += 130;
    seal_hkdf(all, n, z, 32, "remote pair line", h->line, 32);
    seal_hkdf(all, n, z, 32, "remote pair offer", h->offer, 32);
    seal_hkdf(all, n, z, 32, "remote pair stored", h->stored, 32);
    seal_hkdf(all, n, z, 32, "remote pair check", b, 4);
    snprintf(h->check, 5, "%04u", (((unsigned)b[0] << 24) | (unsigned)b[1] << 16 | (unsigned)b[2] << 8 | b[3]) % 10000);
    seal_hkdf(all, n, z, 32, "remote pair digits", b, 4);
    snprintf(h->digits, 7, "%06u", (((unsigned)b[0] << 24) | (unsigned)b[1] << 16 | (unsigned)b[2] << 8 | b[3]) % 1000000);
}
static size_t seal_offer(const Hub *h, const char *json, uint8_t *out) {
    size_t n = strlen(json);
    seal_random(out, 12);
    seal_gcm(h->offer, out, NULL, 0, (const uint8_t *)json, n, out + 12, out + 12 + n);
    return n + 28;
}
#define OFFER "{\"pid\":\"" ID "\",\"hub\":\"aaaaaaaaaaaaaaaa\",\"n\":\"Studio\",\"at\":1000,\"b\":{\"h\":[\"h\"],\"p\":1883,\"t\":0}}"

static void t_codes(void) {
    static PairCode c;
    char k[64], s[32], f[64], json[1024];
    uint8_t b[32] = {9};
    b64url_encode(b, 32, k, sizeof k), b64url_encode(S, 16, s, sizeof s), b64url_encode(b, 32, f, sizeof f);
    snprintf(json, sizeof json, "{\"v\":1,\"id\":\"" ID "\",\"s\":\"%s\",\"k\":\"%s\",\"b\":{\"h\":[\"10.0.0.2\"],\"p\":1883,\"t\":0},\"n\":\"Studio\",\"at\":1}", s, k);
    CHECK(code_read(code_of(json), &c) == CODE_OK && !memcmp(c.secret, S, 16) && !c.b.pinned);
    CHECK_STR(c.name, "Studio");
    CHECK_STR(c.id, ID);
    snprintf(json, sizeof json, "{\"v\":1,\"id\":\"" ID "\",\"s\":\"%s\",\"k\":\"%s\",\"b\":{\"h\":[\"h\"],\"p\":8883,\"t\":1},\"f\":\"%s\",\"n\":\"S\",\"at\":1}", s, k, f);
    CHECK(code_read(code_of(json), &c) == CODE_OK && c.b.pinned && c.b.pin[0] == 9);
    snprintf(json, sizeof json, "{\"v\":1,\"id\":\"" ID "\",\"s\":\"%s\",\"k\":\"%s\",\"b\":{\"h\":[\"h\"],\"p\":8883,\"t\":1},\"n\":\"S\",\"at\":1}", s, k);
    CHECK(code_read(code_of(json), &c) == CODE_BROKEN); /* a certificate, and nothing to know it by */
    snprintf(json, sizeof json, "{\"v\":1,\"id\":\"../../../x/y/zzz\",\"s\":\"%s\",\"k\":\"%s\",\"b\":{\"h\":[\"h\"],\"p\":1883,\"t\":0},\"n\":\"S\",\"at\":1}", s, k);
    CHECK(code_read(code_of(json), &c) == CODE_BROKEN);
    CHECK(code_read(code_of("{\"v\":2}"), &c) == CODE_NEWER && code_read("AR2.whatever", &c) == CODE_NEWER);
    CHECK(code_read("https://example.org", &c) == CODE_FOREIGN && code_read("", &c) == CODE_FOREIGN && code_read("AR", &c) == CODE_FOREIGN);
    CHECK(code_read("AR1.%%%", &c) == CODE_BROKEN && code_read("AR1.", &c) == CODE_BROKEN);
}

static void t_scanned(void) {
    static PairCode c;
    static Pair p;
    Hub hub, liar;
    Handshake h;
    uint8_t out[2048], m[1024], mac[32];
    memset(&c, 0, sizeof c);
    memcpy(c.secret, S, 16);
    CHECK(seal_pair_new(&hub.k) && seal_pair_new(&liar.k) && hs_begin(&h, FAR, "PS Vita", false));
    seal_sha256(hub.k.point, 65, c.mark);
    int n = hs_scan_hello(&h, &c, out, sizeof out);
    CHECK(n > 32 && hs_scan_hello(&h, &c, out, 40) == -1);
    n = hs_scan_hello(&h, &c, out, sizeof out);
    Part parts[] = {{"remote", 6}, {out + 32, (size_t)n - 32}};
    seal_hmac(S, 16, parts, 2, mac);
    CHECK(!memcmp(mac, out, 32));
    out[n] = 0;
    CHECK(strstr((char *)out + 32, "\"far\":\"" FAR "\"") && strstr((char *)out + 32, "\"n\":\"PS Vita\"") && !strstr((char *)out + 32, "\"r\""));
    hub_derive(&hub, S, 16, (char *)out + 32);
    for (int lie = 1; lie >= 0; lie--) { /* one that knows the secret (a photo of the code) but not the key */
        cJSON *o = key_json(lie ? &liar : &hub);
        char *s = cJSON_PrintUnformatted(o);
        Part q[] = {{"hub", 3}, {s, strlen(s)}};
        seal_hmac(S, 16, q, 2, m);
        memcpy(m + 32, s, strlen(s));
        CHECK(hs_scan_answer(&h, &c, m, 32 + strlen(s)) == !lie);
        m[0] ^= 1;
        CHECK(!hs_scan_answer(&h, &c, m, 32 + strlen(s)));
        free(s);
        cJSON_Delete(o);
    }
    CHECK(!hs_scan_answer(&h, &c, m, 10));
    CHECK_STR(h.check, hub.check);
    size_t len = seal_offer(&hub, OFFER, out);
    CHECK(hs_offer(&h, out, len, 400, &p) && p.ahead == 600 && !memcmp(p.key, hub.line, 32));
    CHECK_STR(p.pid, ID);
    out[20] ^= 1;
    CHECK(!hs_offer(&h, out, len, 400, &p) && !hs_offer(&h, out, 28, 400, &p));
    uint8_t word[32];
    hs_stored(&h, word);
    Part st = {"stored", 6};
    seal_hmac(hub.stored, 32, &st, 1, mac);
    CHECK(!memcmp(word, mac, 32));
    hs_end(&h);
    CHECK(h.said == NULL && h.line[0] == 0);
}

static void t_digits(void) {
    Hub hub;
    Handshake h;
    uint8_t mark[32], salt[32], got[32];
    char r[32];
    CHECK(seal_pair_new(&hub.k) && hs_begin(&h, FAR, "PS Vita", true));
    seal_random(hub.r, 16);
    hs_bind(&h, mark);
    cJSON *o = key_json(&hub);
    b64url_encode(hub.r, 16, r, sizeof r);
    cJSON_AddStringToObject(o, "r", r);
    char *s = cJSON_PrintUnformatted(o);
    CHECK(hs_digits_answer(&h, (uint8_t *)s, strlen(s)));
    seal_sha256(h.said, strlen(h.said), got);
    CHECK(!memcmp(got, mark, 32)); /* what we say is what we were bound to */
    memcpy(salt, hub.r, 16);
    memcpy(salt + 16, h.r, 16);
    hub_derive(&hub, salt, 32, h.said);
    CHECK(strlen(h.digits) == 6);
    CHECK_STR(h.digits, hub.digits);
    CHECK(!hs_digits_answer(&h, (const uint8_t *)"{}", 2));
    free(s);
    cJSON_Delete(o);
    hs_end(&h);
}

static void t_near(void) {
    char name[64];
    int port = 0;
    const char *ok = "{\"v\":1,\"n\":\"Studio\",\"p\":5000}";
    CHECK(near_read(ok, strlen(ok), name, &port) && port == 5000);
    CHECK_STR(name, "Studio");
    const char *bad[] = {"", "x", "{\"v\":2,\"p\":1}", "{\"v\":1,\"p\":0}", "{\"v\":1,\"p\":70000}", "{\"v\":1}"};
    for (size_t i = 0; i < sizeof bad / sizeof *bad; i++) CHECK(!near_read(bad[i], strlen(bad[i]), name, &port));
}

int main(void) {
    RUN(t_codes);
    RUN(t_scanned);
    RUN(t_digits);
    RUN(t_near);
    return TEST_RESULT();
}
