#include "reply.h"

#include <stdio.h>
#include <string.h>

const char *const REPLY_PRESET_CONTINUE = "Continue.";
const char *const REPLY_PRESET_VERIFY = "Verify your work further before you finish.";

void reply_init(Reply *r) {
    memset(r, 0, sizeof *r);
    r->allow_text = r->allow_stop = true;
    r->line = -1;
}

void reply_free(Reply *r) {
    photo_free(r->photo);
    photo_free(r->sent_photo);
    r->photo = r->sent_photo = NULL;
}

/* A draft is text, a photo, or both. */
static bool has_draft(const Reply *r) { return r->draft[0] || r->photo; }

bool reply_in_flight(const Reply *r) {
    return r->kind == RK_TEXT && (r->status == RS_SENDING || r->status == RS_QUEUED);
}

static bool final_state(ReplyStatus s) {
    return s == RS_DELIVERED || s == RS_STOPPED || s == RS_IGNORED || s == RS_CANCELLED;
}

bool reply_has_peek(const Reply *r, uint64_t now) {
    if (r->voice != VS_NONE) return true; /* listening or transcribing */
    if (has_draft(r) || r->status == RS_SENDING || r->status == RS_QUEUED || r->status == RS_STOPPING ||
        r->status == RS_FAILED)
        return true;
    return final_state(r->status) && now - r->status_ms < REPLY_FADE_MS;
}

ReplyLayout reply_layout(const Reply *r, bool idle, bool working) {
    ReplyLayout l;
    memset(&l, 0, sizeof l);
    if (!idle && !working) return l;
    if (r->allow_text && has_draft(r)) {
        l.box = RB_DRAFT;
        l.box_items[l.n_box++] = RR_SEND;
        l.box_items[l.n_box++] = RR_SPEAK; /* "Keep speaking": more voice, appended */
        l.box_items[l.n_box++] = RR_EDIT;
        if (r->photo) l.box_items[l.n_box++] = RR_REMOVE_PHOTO;
        l.box_items[l.n_box++] = RR_DISCARD;
    } else if (r->allow_text && reply_in_flight(r) && r->sent_typed) {
        l.box = RB_QUEUED;
        l.box_items[l.n_box++] = RR_EDIT;
        /* Without words, removing the photo would send an empty reply: Discard covers it. */
        if (r->sent_photo && r->sent[0]) l.box_items[l.n_box++] = RR_REMOVE_PHOTO;
        l.box_items[l.n_box++] = RR_DISCARD;
    }
    if (r->allow_text && l.box == RB_NONE) {
        l.rows[l.n_rows++] = RR_TYPE;
        l.rows[l.n_rows++] = RR_SPEAK;
        if (r->allow_photo) l.rows[l.n_rows++] = RR_PHOTO;
    }
    return l;
}

static int n_lines(const ReplyLayout *l) { return l->n_rows + (l->box != RB_NONE ? 1 : 0); }

bool reply_selected(const Reply *r, const ReplyLayout *l, ReplyItem *out) {
    if (r->line < 0 || r->line >= n_lines(l)) return false;
    if (r->line < l->n_rows) *out = l->rows[r->line];
    else if (r->col >= 0 && r->col < l->n_box) *out = l->box_items[r->col];
    else return false;
    return true;
}

void reply_move(Reply *r, const ReplyLayout *l, int dy, int dx) {
    int n = n_lines(l);
    if (n == 0) return;
    if (dy) {
        int line = r->line < 0 ? (dy > 0 ? 0 : n - 1) : r->line + dy;
        if (line < 0) line = 0;
        if (line >= n) line = n - 1;
        if (line != r->line) r->col = 0;
        r->line = line;
    }
    if (dx && r->line == l->n_rows && l->n_box > 0) {
        int col = r->col + dx;
        r->col = col < 0 ? 0 : col >= l->n_box ? l->n_box - 1 : col;
    }
}

void reply_select(Reply *r, int line, int col) {
    r->line = line;
    r->col = col;
}

/* Close the drawer, leaving a peek while a draft or a typed reply is pending. */
static void fold(Reply *r) {
    r->drawer = has_draft(r) || (reply_in_flight(r) && r->sent_typed) ? RD_PEEK : RD_HIDDEN;
}

bool reply_square(Reply *r, bool idle, bool working, uint64_t now) {
    (void)now;
    if (!idle && !working) return false;
    ReplyLayout l = reply_layout(r, idle, working);
    if (r->drawer != RD_OPEN && l.n_rows == 0 && l.box == RB_NONE) return false;
    if (r->drawer == RD_OPEN) {
        fold(r);
    } else {
        r->drawer = RD_OPEN;
        r->line = -1;
        r->col = 0;
    }
    return true;
}

void reply_back(Reply *r, uint64_t now) {
    (void)now;
    if (r->drawer == RD_OPEN) fold(r);
}

static void set_status(Reply *r, ReplyStatus s, uint64_t now) {
    r->status = s;
    r->status_ms = now;
}

/* Start tracking a new reply; it replaces whatever was in flight. photo (owned
 * from now on) goes with it; the previous reply's photo is freed unless it is the same. */
static ReplyAct send(Reply *r, ReplyKind kind, const char *text, bool typed, const char *new_id, uint64_t now,
                     Photo *photo) {
    ReplyAct a = {RA_PUBLISH, kind, "", NULL, NULL};
    if (r->sent_photo != photo) photo_free(r->sent_photo);
    r->sent_photo = photo;
    a.photo = photo;
    snprintf(r->id, sizeof r->id, "%s", new_id);
    r->kind = kind;
    if (text != r->sent) snprintf(r->sent, sizeof r->sent, "%s", text ? text : "");
    r->sent_typed = typed;
    r->acked = false;
    set_status(r, RS_SENDING, now);
    snprintf(a.id, sizeof a.id, "%s", r->id);
    a.text = r->sent;
    return a;
}

/* UTF-8 code points: what the keyboard counts. */
static int chars(const char *s) {
    int n = 0;
    for (; *s; s++)
        if (((unsigned char)*s & 0xC0) != 0x80) n++;
    return n;
}

/* A typed reply that didn't get through comes back to the draft, unless the user
 * has started a new one; its photo comes back with it or is dropped. */
static void restore_sent(Reply *r) {
    if (r->sent_typed && !has_draft(r)) {
        snprintf(r->draft, sizeof r->draft, "%s", r->sent);
        r->photo = r->sent_photo;
    } else {
        photo_free(r->sent_photo);
    }
    r->sent_photo = NULL;
}

static ReplyAct start_voice(Reply *r, const char *new_id, uint64_t now) {
    ReplyAct a = {RA_NONE, RK_TEXT, "", NULL, NULL};
    if (r->voice != VS_NONE) return a;
    r->voice = VS_RECORDING;
    r->voice_ms = now;
    snprintf(r->voice_id, sizeof r->voice_id, "%s", new_id);
    a.kind = RA_START_VOICE;
    snprintf(a.id, sizeof a.id, "%s", new_id);
    return a;
}

ReplyAct reply_activate(Reply *r, bool idle, bool working, const char *new_id, uint64_t now) {
    ReplyAct none = {RA_NONE, RK_TEXT, "", NULL, NULL};
    ReplyLayout l = reply_layout(r, idle, working);
    ReplyItem it;
    if (!reply_selected(r, &l, &it)) return none;
    ReplyAct a = none;
    switch (it) {
    case RR_TYPE:
        r->editing_sent = false;
        a.kind = RA_OPEN_IME;
        a.text = r->draft;
        break;
    case RR_SPEAK:
        a = start_voice(r, new_id, now);
        break;
    case RR_PHOTO:
        a.kind = RA_OPEN_CAMERA;
        break;
    case RR_REMOVE_PHOTO:
        if (l.box == RB_QUEUED) {
            a = send(r, RK_TEXT, r->sent, true, new_id, now, NULL);
        } else {
            photo_free(r->photo);
            r->photo = NULL;
            if (!has_draft(r)) r->line = -1;
            else r->col = 0;
        }
        break;
    case RR_EDIT: {
        const char *text = l.box == RB_QUEUED ? r->sent : r->draft;
        if (chars(text) > REPLY_KEYBOARD_CHARS) { /* never open the keyboard on a cut copy */
            a.kind = RA_TOAST;
            a.text = "Too long to edit — Send or Discard";
            break;
        }
        r->editing_sent = l.box == RB_QUEUED;
        a.kind = RA_OPEN_IME;
        a.text = text;
        break;
    }
    case RR_SEND: {
        char text[REPLY_BYTES];
        snprintf(text, sizeof text, "%s", r->draft);
        r->draft[0] = 0;
        Photo *p = r->photo;
        r->photo = NULL;
        a = send(r, RK_TEXT, text, true, new_id, now, p);
        fold(r);
        break;
    }
    case RR_DISCARD:
        if (l.box == RB_QUEUED) {
            a.kind = RA_PUBLISH;
            a.rkind = RK_CANCEL;
            snprintf(a.id, sizeof a.id, "%s", r->id);
            r->sent_typed = false;
            photo_free(r->sent_photo);
            r->sent_photo = NULL;
            set_status(r, RS_CANCELLED, now);
        } else {
            r->draft[0] = 0;
            photo_free(r->photo);
            r->photo = NULL;
        }
        fold(r);
        break;
    }
    return a;
}

/* ↑ is offered when Speak would be: text allowed and no typed reply waiting. */
static bool can_speak(const Reply *r) { return r->allow_text && !(reply_in_flight(r) && r->sent_typed && !has_draft(r)); }

ReplyHint reply_quick_hint(const Reply *r, ReplyQuick q, bool idle, bool working) {
    ReplyHint h = {false, false, "", "", false};
    if (!idle && !working) return h;
    h.show = true;
    if (q == RQ_PHOTO) { /* also while a typed reply waits: the photo joins it */
        h.greyed = !r->allow_text || !r->allow_photo;
        h.after = h.greyed ? "photo — not supported" : "take a photo";
    } else if (q == RQ_SPEAK) {
        h.before = "hold";
        h.after = r->draft[0] ? "to keep speaking" : "to speak";
        h.greyed = !can_speak(r);
        if (!r->allow_text) h.after = "to speak — not supported";
    } else if (idle) {
        h.greyed = !r->allow_text;
        h.after = h.greyed ? "quick reply — not supported"
                  : q == RQ_LEFT ? "quick reply \"continue\"" : "quick reply \"further verify\"";
    } else if (q == RQ_LEFT) {
        h.greyed = !r->allow_stop;
        h.after = h.greyed ? "待った! — not supported" : "待った!";
        h.danger = !h.greyed;
    } else {
        h.show = false; /* → while working: reserved */
    }
    return h;
}

ReplyAct reply_quick(Reply *r, ReplyQuick q, bool idle, bool working, const char *new_id, uint64_t now) {
    ReplyAct a = {RA_NONE, RK_TEXT, "", NULL, NULL};
    ReplyHint h = reply_quick_hint(r, q, idle, working);
    if (!h.show || h.greyed) return a;
    if (q == RQ_PHOTO) {
        a.kind = RA_OPEN_CAMERA;
        return a;
    }
    if (q == RQ_SPEAK) {
        a = start_voice(r, new_id, now);
        if (a.kind == RA_START_VOICE && r->drawer == RD_OPEN) r->drawer = RD_PEEK;
        return a;
    }
    if (idle) {
        a = send(r, RK_TEXT, q == RQ_LEFT ? REPLY_PRESET_CONTINUE : REPLY_PRESET_VERIFY, false, new_id, now, NULL);
    } else {
        /* The listener drops a queued reply when it stops the agent; keep the words and photo. */
        if (reply_in_flight(r)) restore_sent(r);
        a = send(r, RK_STOP, "", false, new_id, now, NULL);
    }
    fold(r);
    return a;
}

ReplyAct reply_ime_done(Reply *r, const char *text, bool entered, const char *new_id, uint64_t now) {
    ReplyAct none = {RA_NONE, RK_TEXT, "", NULL, NULL};
    bool editing_sent = r->editing_sent;
    r->editing_sent = false;
    if (!entered) return none;
    if (!r->allow_text) {
        if (!r->draft[0]) snprintf(r->draft, sizeof r->draft, "%s", text);
        return none;
    }
    if (editing_sent) {
        if (!text[0] || !reply_in_flight(r)) return none;
        return send(r, RK_TEXT, text, true, new_id, now, r->sent_photo); /* the listener keeps only the newest */
    }
    snprintf(r->draft, sizeof r->draft, "%s", text);
    return none;
}

ReplyAct reply_photo_attach(Reply *r, Photo *p, const char *new_id, uint64_t now) {
    ReplyAct none = {RA_NONE, RK_TEXT, "", NULL, NULL};
    if (!r->allow_text || !r->allow_photo) {
        photo_free(p);
        return none;
    }
    if (!has_draft(r) && reply_in_flight(r) && r->sent_typed)
        return send(r, RK_TEXT, r->sent, true, new_id, now, p); /* the queued reply takes it */
    photo_free(r->photo);
    r->photo = p;
    r->drawer = RD_OPEN;
    ReplyLayout l = reply_layout(r, true, false);
    reply_select(r, l.n_rows, 0); /* on Send */
    return none;
}

void reply_build_failed(Reply *r, uint64_t now) {
    set_status(r, RS_FAILED, now);
    restore_sent(r);
}

void reply_on_state(Reply *r, const char *id, const char *state, uint64_t now) {
    if (!r->id[0] || strcmp(id, r->id)) return;
    if (strcmp(state, "received") && strcmp(state, "queued") && strcmp(state, "delivered") &&
        strcmp(state, "stopping") && strcmp(state, "stopped") && strcmp(state, "ignored") &&
        strcmp(state, "cancelled") && strcmp(state, "failed")) return;
    r->acked = true;
    if (!strcmp(state, "queued")) set_status(r, RS_QUEUED, now);
    else if (!strcmp(state, "delivered")) set_status(r, RS_DELIVERED, now);
    else if (!strcmp(state, "stopping")) set_status(r, RS_STOPPING, now);
    else if (!strcmp(state, "stopped")) set_status(r, RS_STOPPED, now);
    else if (!strcmp(state, "ignored")) set_status(r, RS_IGNORED, now);
    else if (!strcmp(state, "cancelled")) set_status(r, RS_CANCELLED, now);
    else if (!strcmp(state, "failed")) {
        set_status(r, RS_FAILED, now);
        restore_sent(r);
    }
    if (final_state(r->status)) { /* delivered, or gone for good */
        photo_free(r->sent_photo);
        r->sent_photo = NULL;
    }
}

ReplyAct reply_tick(Reply *r, uint64_t now) {
    ReplyAct a = {RA_NONE, RK_TEXT, "", NULL, NULL};
    if (r->status == RS_SENDING && !r->acked && now - r->status_ms > REPLY_ACK_MS) {
        set_status(r, RS_FAILED, now);
        restore_sent(r);
        a.kind = RA_WITHDRAW;
    } else if (final_state(r->status) && now - r->status_ms >= REPLY_FADE_MS) {
        set_status(r, RS_NONE, now);
    }
    return a;
}

bool reply_sync(Reply *r, bool request_pending, uint64_t now) {
    (void)now;
    if (request_pending && r->drawer == RD_OPEN) fold(r);
    return request_pending && r->voice == VS_RECORDING;
}

/* ---------- voice ---------- */

void reply_voice_stop(Reply *r, bool send, uint64_t now) {
    if (r->voice != VS_RECORDING) return;
    if (send) {
        r->voice = VS_TRANSCRIBING;
        r->voice_ms = now;
    } else {
        r->voice = VS_NONE;
        r->voice_id[0] = 0;
    }
}

/* Never truncates: a transcript that does not fit is not added at all. */
static VoiceOutcome append(Reply *r, const char *text, bool idle, bool working) {
    size_t have = strlen(r->draft), add = strlen(text);
    if (have + (have ? 1 : 0) + add >= sizeof r->draft) return VO_FULL;
    if (have) r->draft[have++] = ' ';
    memcpy(r->draft + have, text, add + 1);
    if (r->drawer == RD_OPEN) { /* ready to send */
        ReplyLayout l = reply_layout(r, idle, working);
        if (l.box == RB_DRAFT) reply_select(r, l.n_rows, 0);
    } else {
        fold(r);
    }
    return VO_ADDED;
}

VoiceOutcome reply_on_voice(Reply *r, const char *id, const char *text, bool is_error, bool keyboard_open,
                            bool idle, bool working, uint64_t now) {
    (void)now;
    if (r->voice != VS_TRANSCRIBING || strcmp(id, r->voice_id)) return VO_IGNORED;
    r->voice = VS_NONE;
    r->voice_id[0] = 0;
    if (is_error) return VO_ERROR;
    if (keyboard_open) {
        snprintf(r->voice_held, sizeof r->voice_held, "%s", text);
        return VO_HELD;
    }
    return append(r, text, idle, working);
}

VoiceOutcome reply_voice_flush(Reply *r, bool idle, bool working) {
    if (!r->voice_held[0]) return VO_IGNORED;
    VoiceOutcome o = append(r, r->voice_held, idle, working);
    r->voice_held[0] = 0;
    return o;
}

bool reply_voice_timed_out(Reply *r, uint64_t now) {
    if (r->voice != VS_TRANSCRIBING || now - r->voice_ms < REPLY_VOICE_TIMEOUT_MS) return false;
    r->voice = VS_NONE;
    r->voice_id[0] = 0;
    return true;
}
