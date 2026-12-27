/* Exercise the real UI with a recording renderer, without a Vita GPU/font. */
#include <stdlib.h>
#include <vita2d.h>

#include "gfx.h"
#include "photo.h"
#include "protocol.h"
#include "ui.h"
#include "util.h"
#include "test.h"

typedef struct { int x, y, w, h; unsigned color; char text[256]; } Draw;
static Draw draws[2048];
static int n_draws, n_icon_lines;
static int icon_draws, icon_loads, icon_frees;
static unsigned icon_pool_used;
static bool missing_icons;
static vita2d_texture icons[3] = {{AGENT_CLAUDE}, {AGENT_CODEX}, {AGENT_KIRO}};

vita2d_texture *vita2d_load_PNG_file(const char *path) {
    icon_loads++;
    if (missing_icons) return NULL;
    if (!strcmp(path, "app0:icons/claude.png")) return &icons[0];
    if (!strcmp(path, "app0:icons/codex.png")) return &icons[1];
    CHECK_STR(path, "app0:icons/kiro.png");
    return &icons[2];
}

void vita2d_free_texture(vita2d_texture *texture) {
    CHECK(texture == &icons[0] || texture == &icons[1] || texture == &icons[2]);
    icon_frees++;
}

void vita2d_draw_texture(const vita2d_texture *texture, float x, float y) {
    CHECK(texture == &icons[0] || texture == &icons[1] || texture == &icons[2]);
    CHECK(x >= 0 && x + 24 <= SCREEN_W);
    icon_draws++;
    icon_pool_used += 4 * 20; /* SDK texture quad: 4 texture vertices */
}

static void record(int x, int y, int w, int h, unsigned color, const char *s, int n) {
    if (n_draws >= 2048) abort();
    Draw *d = &draws[n_draws++];
    *d = (Draw){.x=x, .y=y, .w=w, .h=h, .color=color};
    if (s) snprintf(d->text, sizeof d->text, "%.*s", n < 0 ? (int)strlen(s) : n, s);
}

bool gfx_init(void) { return true; }
int gfx_char_width(FontFace f, int size, const char *s, int nbytes) { return size / 2; }
int gfx_text_width(FontFace f, int size, const char *s, int n) {
    if (n < 0) n = (int)strlen(s);
    int w = 0;
    for (int i = 0; i < n;) {
        unsigned len = utf8_seq_len(s + i, (size_t)(n - i));
        i += len ? (int)len : 1;
        w += size / 2;
    }
    return w;
}
int gfx_text(FontFace f, int x, int y, unsigned c, int size, const char *s, int n) {
    int w = gfx_text_width(f, size, s, n);
    record(x, y, w, size, c, s, n);
    return x + w;
}
int gfx_text_spaced(FontFace f, int x, int y, unsigned c, int size, int spacing, const char *s) {
    return gfx_text(f, x, y, c, size, s, -1);
}
void gfx_rect(int x, int y, int w, int h, unsigned c) { record(x,y,w,h,c,NULL,0); }
void gfx_round_rect(int x, int y, int w, int h, int r, unsigned c) { gfx_rect(x,y,w,h,c); }
void gfx_panel(int x, int y, int w, int h, int r, unsigned border, unsigned fill) { gfx_rect(x,y,w,h,fill); }
void gfx_dashed_panel(int x, int y, int w, int h, unsigned c) { gfx_rect(x,y,w,h,c); }
void gfx_circle(int cx, int cy, int r, unsigned c) {}
void gfx_ring(int cx, int cy, int r, int thick, unsigned c, unsigned bg) {}
void gfx_ring_outline(int cx, int cy, int r, float thick, unsigned c) {}
void gfx_line(float x0, float y0, float x1, float y1, float thick, unsigned c) { n_icon_lines++; }
void gfx_glyph(Glyph g, int x, int y, int size, unsigned bg) {}
void gfx_scanlines(void) {}
void gfx_clip(int x0, int y0, int x1, int y1) {}
typedef struct { int x, y, w, h, pw, ph; const uint32_t *px; } ImageDraw;
static ImageDraw images[16];
static int n_images;
void gfx_image(int x, int y, int w, int h, const uint32_t *px, int pw, int ph) {
    if (n_images < 16) images[n_images++] = (ImageDraw){x, y, w, h, pw, ph, px};
}
void vita2d_set_clear_color(unsigned color) {}
void vita2d_enable_clipping(void) {}
void vita2d_disable_clipping(void) {}
NetError net_broker_error(int index) { return NETERR_NONE; }
bool net_link(const char *pid, NetLink *out) {
    *out = (NetLink){.state = pid[0] == '0' ? LINK_HERE : pid[0] == '2' ? LINK_BUSY : LINK_AWAY, .by = "Bed"};
    return pid[0] != '1';
}

static bool text_is(const char *text, unsigned color) {
    for (int i = 0; i < n_draws; i++)
        if (!strcmp(draws[i].text, text) && draws[i].color == color) return true;
    return false;
}

static void session(Model *m, const char *sid, const char *status) {
    StatusMsg msg;
    CHECK(protocol_parse_status(status, strlen(status), &msg));
    model_on_status(m, sid, &msg, 0);
    const char *turn = "{\"items\":[{\"k\":\"you\",\"t\":\"prompt\"},"
                       "{\"k\":\"assistant\",\"t\":\"# Heading\\n\\nordinary `inline` **strong**\"}]}";
    TurnItem *items;
    int n;
    CHECK(protocol_parse_turn(turn, strlen(turn), &items, &n, NULL));
    model_on_turn(m, sid, items, n, 0, 0);
}

static void t_theme_switch_preserves_semantic_colors_and_body(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-ui", "{\"state\":\"idle\"}");
    session(&m, "codex-ui", "{\"state\":\"idle\",\"agent\":\"codex\"}");
    UiView v = {.net=NET_UP, .battery_pct=-1};
    for (int agent = 0; agent < 2; agent++) {
        model_select(&m, agent, 0);
        n_draws = n_icon_lines = icon_draws = 0;
        ui_draw(&m, &v, 0);
        unsigned brand = agent ? RGBA8(0xff,0xff,0xff,255) : RGBA8(0xff,0xb3,0x5c,255);
        CHECK(text_is("AGENT", brand) && text_is("REMOTE", brand));
        CHECK(text_is("Heading", brand) && text_is("inline", brand));
        CHECK(text_is("YOU", RGBA8(0xe8,0x7a,0x90,255)));
        CHECK(text_is("SOFA", RGBA8(0xe8,0x7a,0x90,255)));
        CHECK(text_is("ordinary ", agent ? RGBA8(0xc7,0xc9,0xcd,255) : RGBA8(0xc9,0xbb,0xa9,255)));
        CHECK(text_is("strong", agent ? RGBA8(0xf1,0xf2,0xf3,255) : RGBA8(0xf1,0xe6,0xd6,255)));
        CHECK(n_icon_lines == 0 && icon_draws == 0); /* no Agent icon on the main page */
        CHECK(draws[0].color == (agent ? RGBA8(0x10,0x11,0x12,255) : RGBA8(0x17,0x12,0x0f,255)));
        bool you_line = false;
        for (int i = 0; i < n_draws; i++)
            if (draws[i].w == 3 && draws[i].color == RGBA8(0x61,0x33,0x3c,255)) you_line = true;
        CHECK(you_line);
    }
    m.mode = MODE_DESK;
    n_draws = 0;
    ui_draw(&m, &v, 0);
    CHECK(text_is("DESK", RGBA8(0x2e,0xa9,0xdf,255)));
    model_free(&m);
}

static void t_list_icons_and_modal_capabilities(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-list", "{\"state\":\"idle\"}");
    session(&m, "codex-list", "{\"state\":\"idle\",\"agent\":\"codex\","
            "\"capabilities\":{\"approval\":true,\"reply\":false}}");
    SessionList l;
    list_open(&l, &m);
    l.cursor = 1;
    UiView v = {.net=NET_UP, .battery_pct=-1};
    n_draws = n_icon_lines = icon_draws = 0;
    ui_draw_sessions(&m, &l, &v, 0);
    CHECK(n_icon_lines == 0 && icon_draws == 2);
    l.tooltip = true;
    snprintf(l.tooltip_sid, sizeof l.tooltip_sid, "%s", m.s[1].sid);
    n_draws = 0;
    ui_draw_sessions(&m, &l, &v, 0);
    unsigned muted = RGBA8(0xa1,0xa5,0xab,255);
    CHECK(text_is("Codex · Available controls for this session.", muted));
    CHECK(text_is("SUPPORTED", RGBA8(0xff,0xff,0xff,255)));
    CHECK(text_is("UNSUPPORTED", muted) && text_is("UNVERIFIED", muted));
    CHECK(ui_hit_test(50,110).kind == HIT_NONE); /* no tap through to a row */
    CHECK(m.cur == 0 && m.mode == MODE_SOFA);
    model_free(&m);
}

static bool rect_is(int x, int y, int w, int h, unsigned color) {
    for (int i = 0; i < n_draws; i++) {
        const Draw *d = &draws[i];
        if (!d->text[0] && d->x == x && d->y == y && d->w == w && d->h == h && d->color == color) return true;
    }
    return false;
}

static Pairs no_pairs;
static bool shows(const char *part) {
    for (int i = 0; i < n_draws; i++)
        if (strstr(draws[i].text, part)) return true;
    return false;
}

static void t_pairing_pages(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    AppConfig cfg;
    config_defaults(&cfg);
    static Pairs ps;
    ps.n = 4;
    const char *names[] = {"Studio", "Laptop", "Attic", "Cellar"};
    for (int i = 0; i < 4; i++) snprintf(ps.p[i].pid, sizeof ps.p[i].pid, "%d", i), strcpy(ps.p[i].name, names[i]), strcpy(ps.p[i].b.host[0], i == 1 ? "10.0.0.9" : "10.0.0.2"), ps.p[i].b.n_hosts = 1, ps.p[i].b.port = 1883;
    SettingsState st = {0};
    UiView v = {.net=NET_UP, .battery_pct=-1};
    n_draws = 0;
    ui_draw_settings(&m, &cfg, &ps, &st, 0, &v, 0);
    CHECK(shows("Studio") && shows("CONNECTED") && shows("OTHER BROKER") && !shows("SWITCH BROKER") && !shows("Add broker"));
    st.cursor = 1; /* the one at another broker */
    n_draws = 0;
    ui_draw_settings(&m, &cfg, &ps, &st, 0, &v, 0);
    CHECK(shows("CONNECTED") && shows("SWITCH BROKER"));
    bool gone = false, busy = false;
    for (int i = 1; i < 4; i++) {
        ps.active = i;
        n_draws = 0;
        ui_draw_settings(&m, &cfg, &ps, &st, i, &v, 0);
        gone |= shows("NOT THERE");
        busy |= shows("IN USE BY Bed");
    }
    CHECK(gone && busy);
    ps.active = st.cursor = 0;
    n_draws = 0;
    v.paired = false;
    ui_draw(&m, &v, 0);
    CHECK(shows("Pair a computer"));
    n_draws = 0;
    v.paired = true;
    ui_draw(&m, &v, 0);
    CHECK(shows("No sessions yet") && !shows("Pair a computer"));
    v.busy_by = "Bed";
    n_draws = 0;
    ui_draw(&m, &v, 0);
    CHECK(shows("in use by Bed"));

    PairView p = {.camera = true};
    const struct { PairStep step; const char *has; } steps[] = {
        {PAIR_SCAN, "Use six digits"}, {PAIR_JOIN, "Studio"}, {PAIR_CHECK, "0427"}, {PAIR_SEARCH, "Looking for a computer"},
        {PAIR_DIGITS, "123 456"}, {PAIR_SURE, "Does Studio say"}, {PAIR_DONE, "Paired with Studio"}, {PAIR_FAILED, "It went wrong"}};
    strcpy(p.name, "Studio"), strcpy(p.check, "0427"), strcpy(p.digits, "123456");
    for (size_t i = 0; i < sizeof steps / sizeof *steps; i++) {
        p.step = steps[i].step;
        p.note = p.step == PAIR_FAILED ? "It went wrong" : NULL;
        n_draws = 0;
        ui_draw_pairing(&p, NULL, &v, 0);
        CHECK(shows(steps[i].has));
        if (!shows(steps[i].has)) fprintf(stderr, "no \"%s\"\n", steps[i].has);
        for (int k = 0; k < n_draws; k++)
            if (draws[k].x + draws[k].w > SCREEN_W) {
                CHECK(false);
                fprintf(stderr, "too wide: %s\n", draws[k].text);
            }
    }
    model_free(&m);
}

static void t_app_pages_and_highlighted_agent_popup_are_independent(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-app", "{\"state\":\"idle\"}");
    session(&m, "codex-app", "{\"state\":\"idle\",\"agent\":\"codex\",\"capabilities\":{\"reply\":true}}");
    UiView v = {.net=NET_UP, .battery_pct=-1};
    AppConfig cfg;
    config_defaults(&cfg);
    cfg.n_brokers = 0; /* all application settings fit on screen */
    SettingsState settings = {0};
    unsigned app = RGBA8(0xdd,0xd2,0x3b,255), bg = RGBA8(0x15,0x17,0x0f,255);
    for (int current = 0; current < 2; current++) {
        model_select(&m, current, 0);
        SessionList l;
        list_open(&l, &m);
        n_draws = 0;
        ui_draw_sessions(&m, &l, &v, 0);
        CHECK(text_is("AGENT", app) && text_is("REMOTE", app) && text_is("//", app));
        CHECK(rect_is(0, 0, SCREEN_W, SCREEN_H, bg));
        n_draws = 0;
        ui_draw_settings(&m, &cfg, &no_pairs, &settings, -1, &v, 0);
        CHECK(text_is("AGENT", app) && text_is("+ Pair a computer", app) && text_is("+ Add broker", app));
        CHECK(text_is("ON", app));
        CHECK(rect_is(0, 0, SCREEN_W, SCREEN_H, bg));
        for (int highlighted = 0; highlighted < 2; highlighted++) {
            l.tooltip = true;
            l.cursor = highlighted;
            snprintf(l.tooltip_sid, sizeof l.tooltip_sid, "%s", m.s[highlighted].sid);
            n_draws = 0;
            ui_draw_sessions(&m, &l, &v, 0);
            CHECK(text_is("AGENT", app)); /* title bar stays application colored */
            unsigned brand = highlighted ? RGBA8(0xff,0xff,0xff,255) : RGBA8(0xff,0xb3,0x5c,255);
            unsigned panel = highlighted ? RGBA8(0x1e,0x1f,0x21,255) : RGBA8(0x21,0x1a,0x15,255);
            CHECK(text_is("SUPPORTED", brand));
            CHECK(rect_is(100, 53, 760, 408, panel)); /* six capability rows */
            CHECK(rect_is(0, 514, SCREEN_W, 30, RGBA8(0x11,0x14,0x0c,255)));
            CHECK(m.cur == current && m.mode == MODE_SOFA);
        }
        n_draws = 0;
        ui_draw(&m, &v, 0);
        unsigned brand = current ? RGBA8(0xff,0xff,0xff,255) : RGBA8(0xff,0xb3,0x5c,255);
        CHECK(text_is("AGENT", brand)); /* returning to the conversation restores its Agent */
        CHECK(text_is("YOU", RGBA8(0xe8,0x7a,0x90,255)));
    }
    model_free(&m);
}

static void t_full_codex_list_fits_frame_pool(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    for (int i = 0; i < MAX_SESSIONS; i++) {
        char sid[24];
        snprintf(sid, sizeof sid, "codex-budget-%d", i);
        session(&m, sid, "{\"state\":\"idle\",\"agent\":\"codex\"}");
    }
    UiView v = {.net=NET_UP, .battery_pct=-1};
    SessionList l;
    list_open(&l, &m);
    /* Exercise every scroll position and mixed lists, then the modal too. */
    for (int mix = 0; mix < 2; mix++) {
        if (mix) for (int i = 0; i < m.n; i += 2) m.s[i].agent = AGENT_CLAUDE;
        for (int row = 0; row < m.n; row++) {
            l.cursor = row;
            for (int modal = 0; modal < 2; modal++) {
                n_draws = n_icon_lines = icon_draws = 0;
                icon_pool_used = 0;
                l.tooltip = modal;
                snprintf(l.tooltip_sid, sizeof l.tooltip_sid, "%s", m.s[row].sid);
                ui_draw_sessions(&m, &l, &v, 0);
                CHECK(icon_draws > 0 && n_icon_lines == 0);
                CHECK(icon_pool_used < 1024); /* <1 KiB, formerly >0.8 MiB per icon */
                CHECK(icon_loads == 3); /* never decode/allocate textures per frame */
            }
        }
    }
    model_free(&m);
}

static void t_missing_artwork_falls_back_without_vector_drawing(void) {
    ui_fini();
    CHECK(icon_frees == 3);
    missing_icons = true;
    CHECK(ui_init());
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "missing-icon", "{\"state\":\"idle\",\"agent\":\"codex\"}");
    SessionList l;
    list_open(&l, &m);
    UiView v = {.net=NET_UP, .battery_pct=-1};
    n_draws = n_icon_lines = icon_draws = 0;
    ui_draw_sessions(&m, &l, &v, 0);
    CHECK(icon_draws == 0 && n_icon_lines == 0);
    CHECK(text_is("CX", RGBA8(0x96,0x9b,0x77,255)));
    model_free(&m);
    ui_fini();
    CHECK(icon_frees == 3); /* NULL texture is never freed or drawn */
}

static bool text_seen(const char *text) {
    for (int i = 0; i < n_draws; i++)
        if (!strcmp(draws[i].text, text)) return true;
    return false;
}

static void t_kiro_remove_dialog_says_end(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "kiro-a", "{\"state\":\"idle\",\"agent\":\"kiro\",\"project\":\"infra\"}");
    session(&m, "codex-b", "{\"state\":\"idle\",\"agent\":\"codex\",\"project\":\"notes\"}");
    SessionList l;
    list_open(&l, &m);
    UiView v = {.net=NET_UP, .battery_pct=-1};
    l.confirming = true;
    snprintf(l.confirm_sid, sizeof l.confirm_sid, "%s", "kiro-a");
    n_draws = 0;
    ui_draw_sessions(&m, &l, &v, 0);
    CHECK(text_seen("End the Kiro session in infra?"));
    CHECK(text_seen("This ends the conversation on the computer."));
    CHECK(text_seen("Keep") && text_seen("End") && !text_seen("Remove"));
    snprintf(l.confirm_sid, sizeof l.confirm_sid, "%s", "codex-b");
    n_draws = 0;
    ui_draw_sessions(&m, &l, &v, 0);
    CHECK(text_seen("Remove notes from the list?") && text_seen("Remove"));
    CHECK(!text_seen("End the Kiro session in notes?"));
    model_free(&m);
}

static int text_color(const char *text) {
    for (int i = 0; i < n_draws; i++)
        if (!strcmp(draws[i].text, text)) return (int)draws[i].color;
    return -1;
}

/* An idle Claude session with its reply drawer open, drawn until the drawer settles. */
static void draw_drawer(Model *m, UiView *v) {
    for (int i = 0; i < 30; i++) {
        n_draws = 0;
        ui_draw(m, v, 0);
    }
}

static void t_speak_row_labels(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    m.s[0].reply.drawer = RD_OPEN;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true};
    draw_drawer(&m, &v);
    CHECK(text_seen("Type…") && text_seen("Speak") && text_seen("hold") && !text_seen("hold ✕"));
    model_free(&m);
}

static void t_speak_row_recording_and_transcribing(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    m.s[0].reply.drawer = RD_OPEN;
    m.s[0].reply.voice = VS_RECORDING;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true, .voice_secs=7, .voice_level=60};
    draw_drawer(&m, &v);
    CHECK(text_seen("0:07"));
    m.s[0].reply.voice = VS_TRANSCRIBING;
    draw_drawer(&m, &v);
    CHECK(text_seen("Transcribing…") && !text_seen("0:07"));
    model_free(&m);
}

static void t_speak_dimmed_without_transcriber(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    m.s[0].reply.drawer = RD_OPEN;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true};
    draw_drawer(&m, &v);
    int on = text_color("Speak"), type = text_color("Type…");
    v.voice_ok = false;
    draw_drawer(&m, &v);
    int off = text_color("Speak");
    CHECK(on == type && off != on && off != -1);
    model_free(&m);
}

static void t_draft_box_keep_speaking(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    Reply *r = &m.s[0].reply;
    r->drawer = RD_OPEN;
    snprintf(r->draft, sizeof r->draft, "%s", "先 review");
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true, .voice_secs=7, .voice_level=50};
    draw_drawer(&m, &v);
    CHECK(text_seen("Send") && text_seen("Keep speaking") && text_seen("Edit") && text_seen("Discard"));
    r->voice = VS_RECORDING; /* the buttons give way to the Speak row's recording line */
    draw_drawer(&m, &v);
    CHECK(text_seen("0:07") && text_seen("release to add") && text_seen("DRAFT"));
    CHECK(!text_seen("Keep speaking") && !text_seen("Send") && !text_seen("RECORDING 0:07"));
    r->voice = VS_TRANSCRIBING;
    draw_drawer(&m, &v);
    CHECK(text_seen("Transcribing…") && !text_seen("Send"));
    model_free(&m);
}

static void t_quick_hint_band(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    UiView v = {.net=NET_UP, .battery_pct=-1};
    n_draws = 0;
    ui_draw(&m, &v, 0);
    CHECK(!text_seen("quick reply \"continue\""));
    v.quick = (ReplyHint){true, false, "", "quick reply \"continue\"", false};
    n_draws = 0;
    ui_draw(&m, &v, 0);
    CHECK(text_seen("quick reply \"continue\""));
    int live = text_color("quick reply \"continue\"");
    bool band = false; /* a full-width, semi-transparent rect behind it */
    for (int i = 0; i < n_draws; i++)
        if (draws[i].w == SCREEN_W && !draws[i].text[0] && (draws[i].color >> 24) < 0xFF && (draws[i].color >> 24) > 0)
            band = true;
    CHECK(band);
    v.quick = (ReplyHint){true, false, "hold", "to speak", false};
    n_draws = 0;
    ui_draw(&m, &v, 0);
    CHECK(text_seen("hold") && text_seen("to speak"));
    v.quick = (ReplyHint){true, true, "", "quick reply \"continue\"", false};
    n_draws = 0;
    ui_draw(&m, &v, 0);
    int grey = text_color("quick reply \"continue\"");
    CHECK(grey != live); /* greyed */
    session(&m, "claude-a", "{\"state\":\"running\",\"project\":\"notes\"}");
    v.quick = reply_quick_hint(&m.s[0].reply, RQ_LEFT, false, true);
    CHECK(v.quick.danger);
    n_draws = 0;
    ui_draw(&m, &v, 0);
    int matta = text_color("待った!");
    CHECK(matta != -1 && matta != live && matta != grey); /* red, as the old row was */
    model_free(&m);
}

static void t_peek_shows_listening(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    m.s[0].reply.drawer = RD_PEEK;
    m.s[0].reply.voice = VS_RECORDING;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true, .voice_secs=3, .voice_level=40};
    draw_drawer(&m, &v);
    CHECK(text_seen("0:03") && text_seen("release to send"));
    CHECK(!text_seen("…")); /* no empty title beside the VOICE chip */
    m.s[0].reply.voice = VS_TRANSCRIBING;
    draw_drawer(&m, &v);
    CHECK(text_seen("Transcribing…") && !text_seen("0:03") && !text_seen("…"));
    model_free(&m);
}

static void t_open_drawer_hints_the_dpad(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    m.s[0].reply.drawer = RD_OPEN;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true};
    draw_drawer(&m, &v);
    CHECK(text_seen("UP/DOWN")); /* the D-pad moves in an open drawer */
    model_free(&m);
}


static Photo *thumb_photo(void) {
    uint8_t *j = malloc(4);
    uint32_t *t = calloc(PHOTO_THUMB_W * PHOTO_THUMB_H, 4);
    return photo_new(j, 4, t);
}

static void draw_frames(Model *m, UiView *v) { /* draw_drawer, counting images in the last frame */
    for (int i = 0; i < 30; i++) {
        n_draws = 0;
        n_images = 0;
        ui_draw(m, v, 0);
    }
}

static const ImageDraw *image_of(const uint32_t *px) {
    for (int i = 0; i < n_images; i++)
        if (images[i].px == px) return &images[i];
    return NULL;
}

static void t_draft_box_draws_thumb(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "codex-a", "{\"state\":\"idle\",\"agent\":\"codex\",\"project\":\"notes\","
            "\"capabilities\":{\"reply\":true,\"stop\":true,\"photo\":true}}");
    Reply *r = &m.s[0].reply;
    snprintf(r->draft, sizeof r->draft, "%s", "make it look like this");
    Photo *p = thumb_photo();
    reply_photo_attach(r, p, "x", 0);
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true};
    draw_frames(&m, &v);
    const ImageDraw *im = image_of(p->thumb);
    CHECK(im != NULL && im->w == PHOTO_THUMB_W && im->h == PHOTO_THUMB_H);
    int text_x = -1;
    for (int i = 0; i < n_draws; i++)
        if (!strcmp(draws[i].text, "make it look like this")) text_x = draws[i].x;
    CHECK(im && text_x >= im->x + im->w); /* the text sits right of the thumbnail */
    CHECK(text_seen("Remove photo") && text_seen("Send"));
    model_free(&m);
}

static void t_queued_box_draws_thumb(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "codex-a", "{\"state\":\"running\",\"agent\":\"codex\",\"project\":\"notes\","
            "\"capabilities\":{\"reply\":true,\"stop\":true,\"photo\":true}}");
    Reply *r = &m.s[0].reply;
    snprintf(r->draft, sizeof r->draft, "%s", "later");
    r->drawer = RD_OPEN;
    reply_select(r, 3, 0); /* Type, Speak, Photo, then the box: Send */
    reply_activate(r, false, true, "q1", 0);
    reply_on_state(r, "q1", "queued", 0);
    Photo *p = thumb_photo();
    reply_photo_attach(r, p, "q2", 0);
    reply_on_state(r, "q2", "queued", 0);
    r->drawer = RD_OPEN;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true};
    draw_frames(&m, &v);
    CHECK(image_of(p->thumb) != NULL && text_seen("Remove photo"));
    model_free(&m);
}

static void t_photo_row_label(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "codex-a", "{\"state\":\"idle\",\"agent\":\"codex\",\"project\":\"notes\","
            "\"capabilities\":{\"reply\":true,\"stop\":true,\"photo\":true}}");
    m.s[0].reply.drawer = RD_OPEN;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true};
    draw_frames(&m, &v);
    CHECK(text_seen("Photo") && text_seen("camera"));
    model_free(&m);
}

static void t_photo_only_peek(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "codex-a", "{\"state\":\"idle\",\"agent\":\"codex\",\"project\":\"notes\","
            "\"capabilities\":{\"reply\":true,\"stop\":true,\"photo\":true}}");
    Reply *r = &m.s[0].reply;
    reply_photo_attach(r, thumb_photo(), "x", 0);
    r->drawer = RD_PEEK;
    UiView v = {.net=NET_UP, .battery_pct=-1, .voice_ok=true};
    draw_frames(&m, &v);
    CHECK(text_seen("DRAFT") && text_seen("Photo attached"));
    model_free(&m);
}

static void t_camera_screen(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    static uint32_t live[640 * 480], frozen[640 * 480];
    UiView v = {.net=NET_UP, .battery_pct=-1, .camera=true, .cam_state=CAM_LIVE, .cam_live=live, .cam_frozen=frozen};
    draw_frames(&m, &v);
    const ImageDraw *im = image_of(live);
    CHECK(im != NULL && im->pw == 640 && im->ph == 480 && im->w == 680 && im->h == 510);
    CHECK(text_seen("Shoot") && text_seen("Cancel") && text_seen("R"));
    CHECK(!text_seen("Use photo") && !text_seen("notes")); /* nothing from the session screen */
    v.cam_state = CAM_FROZEN;
    draw_frames(&m, &v);
    CHECK(image_of(frozen) != NULL && image_of(live) == NULL);
    CHECK(text_seen("Use photo") && text_seen("Retake") && text_seen("Cancel"));
    v.cam_live = NULL; /* no frame yet */
    v.cam_state = CAM_LIVE;
    draw_frames(&m, &v);
    CHECK(n_images == 0 && text_seen("Starting camera…"));
    model_free(&m);
}

static void t_down_hint_band(void) {
    Model m;
    model_init(&m, MODE_SOFA);
    session(&m, "claude-a", "{\"state\":\"idle\",\"project\":\"notes\"}");
    UiView v = {.net=NET_UP, .battery_pct=-1, .quick={true, false, "", "take a photo", false}};
    draw_frames(&m, &v);
    CHECK(text_seen("take a photo"));
    model_free(&m);
}

int main(void) {
    RUN(t_pairing_pages);
    RUN(t_quick_hint_band);
    RUN(t_draft_box_draws_thumb);
    RUN(t_queued_box_draws_thumb);
    RUN(t_photo_row_label);
    RUN(t_photo_only_peek);
    RUN(t_camera_screen);
    RUN(t_down_hint_band);
    RUN(t_peek_shows_listening);
    RUN(t_open_drawer_hints_the_dpad);
    RUN(t_draft_box_keep_speaking);
    RUN(t_speak_row_labels);
    RUN(t_speak_row_recording_and_transcribing);
    RUN(t_speak_dimmed_without_transcriber);
    RUN(t_kiro_remove_dialog_says_end);
    CHECK(ui_init());
    RUN(t_theme_switch_preserves_semantic_colors_and_body);
    RUN(t_list_icons_and_modal_capabilities);
    RUN(t_app_pages_and_highlighted_agent_popup_are_independent);
    RUN(t_full_codex_list_fits_frame_pool);
    RUN(t_missing_artwork_falls_back_without_vector_drawing);
    return TEST_RESULT();
}
