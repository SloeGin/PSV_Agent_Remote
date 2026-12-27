#include "settings.h"

#include <stdio.h>
#include <string.h>

#include "util.h"

static const int DIM_STEPS[] = {60, 300, 600, 0}; /* seconds; 0 = never */

static void toast(SettingsState *s, const char *msg, uint64_t now) {
    snprintf(s->toast, sizeof s->toast, "%s", msg);
    s->toast_until_ms = now + TOAST_MS;
}

/* How many rows of a kind there are. */
static int rows_of(const AppConfig *c, const Pairs *ps, SettingsRow row) {
    switch (row) {
    case ROW_COMPUTER: return ps->n;
    case ROW_BROKER: return ps->n ? 0 : c->n_brokers;
    case ROW_ADD: return ps->n ? 0 : 1;
    default: return 1;
    }
}

int settings_row_index(const AppConfig *c, const Pairs *ps, SettingsRow row) {
    int n = 0;
    for (int r = ROW_COMPUTER; r < (int)row; r++) n += rows_of(c, ps, (SettingsRow)r);
    return n;
}

int settings_row_count(const AppConfig *c, const Pairs *ps) { return settings_row_index(c, ps, ROW_EXIT) + 1; }

SettingsRow settings_row_at(const AppConfig *c, const Pairs *ps, int index) {
    for (int r = ROW_COMPUTER; r < ROW_EXIT; r++) {
        int n = rows_of(c, ps, (SettingsRow)r);
        if (index < n) return (SettingsRow)r;
        index -= n;
    }
    return ROW_EXIT;
}

static int next_dim(int current) {
    int n = (int)(sizeof DIM_STEPS / sizeof *DIM_STEPS);
    for (int i = 0; i < n; i++)
        if (DIM_STEPS[i] == current) return DIM_STEPS[(i + 1) % n];
    return DIM_STEPS[0];
}

SettingsResult settings_handle(SettingsState *s, AppConfig *c, Pairs *ps, const Actions *a, uint64_t now) {
    if (a->back || a->settings) {
        s->open = false;
        return SET_CLOSED;
    }
    int lines = actions_cursor_lines(a);
    int step = lines ? lines : a->sel_dir;
    if (step) {
        s->cursor += step > 0 ? 1 : -1;
        if (s->cursor < 0) s->cursor = 0;
        if (s->cursor >= settings_row_count(c, ps)) s->cursor = settings_row_count(c, ps) - 1;
    }
    SettingsRow row = settings_row_at(c, ps, s->cursor);
    int nth = s->cursor - settings_row_index(c, ps, row);
    if (a->confirm) {
        switch (row) {
        case ROW_COMPUTER:
            if (target_same(&ps->p[ps->active].b, &ps->p[nth].b)) return SET_NONE; /* all computers of a broker are here at once */
            ps->active = nth;
            return SET_PAIRS;
        case ROW_PAIR:
            if (ps->n < MAX_PAIRS) return SET_PAIR;
            toast(s, "Forget a computer first; the list is full", now);
            return SET_NONE;
        case ROW_BROKER: c->active = nth; return SET_CHANGED;
        case ROW_ADD: s->want_ime = true; return SET_NONE;
        case ROW_SOUND: c->sound = !c->sound; return SET_CHANGED;
        case ROW_TOUCH: c->front_touch = !c->front_touch; return SET_CHANGED;
        case ROW_DIM: c->dim_after_s = next_dim(c->dim_after_s); return SET_CHANGED;
        case ROW_EXIT: return SET_EXIT;
        }
    }
    if (a->square && row == ROW_COMPUTER) { /* pairing again takes both devices: not by one press */
        const Pair *p = &ps->p[nth];
        if (strcmp(s->forget, p->pid) || now >= s->forget_until_ms) {
            char msg[64], name[41];
            snprintf(s->forget, sizeof s->forget, "%s", p->pid);
            s->forget_until_ms = now + TOAST_MS;
            utf8_copy(name, sizeof name, p->name, strlen(p->name));
            snprintf(msg, sizeof msg, "Press again to forget %s", name);
            toast(s, msg, now);
            return SET_NONE;
        }
        s->forget[0] = 0;
        pairs_remove(ps, nth);
        toast(s, "Forgotten; remove it on the computer too", now);
        return SET_PAIRS;
    }
    if (a->square && row == ROW_BROKER) {
        if (!config_remove_broker(c, nth)) {
            toast(s, "Keep at least one broker", now);
            return SET_NONE;
        }
        return SET_CHANGED;
    }
    return SET_NONE;
}

SettingsResult settings_ime_result(SettingsState *s, AppConfig *c, const char *text, uint64_t now) {
    Broker b;
    if (!broker_parse(text, &b)) {
        toast(s, "Use an IP like 192.168.1.20:1883 or tls://IP", now);
        return SET_NONE;
    }
    for (int i = 0; i < c->n_brokers; i++)
        if (!b.tls && c->brokers[i].tls && !strcmp(c->brokers[i].host, b.host) && c->brokers[i].port == b.port) {
            toast(s, "Remove it first to make it unencrypted", now); /* no downgrade by a missing prefix */
            return SET_NONE;
        }
    switch (config_add_broker(c, &b)) {
    case BROKER_ADDED: toast(s, "Broker added", now); return SET_CHANGED;
    case BROKER_REPLACED: toast(s, b.tls ? "Now encrypted" : "Now unencrypted", now); return SET_CHANGED;
    case BROKER_EXISTS:
    case BROKER_FULL: break;
    }
    toast(s, "Already listed, or the list is full", now);
    return SET_NONE;
}

const char *settings_error_text(NetError e) {
    switch (e) {
    case NETERR_UNREACHABLE: return "Can't reach broker";
    case NETERR_KEY: return "Key rejected";
    case NETERR_TLS: return "TLS error";
    case NETERR_LOGIN: return "User or password refused";
    case NETERR_CERT: return "Not the broker it was: pair again";
    case NETERR_DATES: return "Its certificate has expired";
    case NETERR_NO_KEY: return "No key: pair this PSV first";
    case NETERR_NONE: break;
    }
    return NULL;
}
