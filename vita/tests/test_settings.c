#include "settings.h"
#include "test.h"

static Pairs g_ps; /* none, unless a test adds some */

static Actions A(void) {
    Actions a;
    memset(&a, 0, sizeof a);
    return a;
}

static void t_switch_active(void) {
    AppConfig c;
    config_defaults(&c);
    Broker b;
    broker_parse("10.0.0.5", &b);
    config_add_broker(&c, &b);
    SettingsState s = {.open = true};
    Actions a = A();
    a.sel_dir = 1;
    settings_handle(&s, &c, &g_ps, &a, 0);
    CHECK(s.cursor == 1);
    settings_handle(&s, &c, &g_ps, &(Actions){.sel_dir = 1}, 0);
    a = A();
    a.confirm = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_CHANGED);
    CHECK(c.active == 1);
}

static void t_cursor_bounds(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = {.open = true};
    Actions a = A();
    a.scroll_lines = -1;
    settings_handle(&s, &c, &g_ps, &a, 0);
    CHECK(s.cursor == 0);
    a.scroll_lines = 1;
    for (int i = 0; i < 10; i++) settings_handle(&s, &c, &g_ps, &a, 0);
    CHECK(s.cursor == 6); /* rows: pair, 1 broker, add, sounds, front touch, dim, exit */
}

static SettingsState at_row(const AppConfig *c, SettingsRow row) {
    SettingsState s = {.open = true};
    s.cursor = settings_row_index(c, &g_ps, row);
    return s;
}

static void t_rows(void) {
    AppConfig c;
    config_defaults(&c);
    CHECK(settings_row_count(&c, &g_ps) == 7);
    CHECK(settings_row_at(&c, &g_ps, 0) == ROW_PAIR);
    CHECK(settings_row_at(&c, &g_ps, 1) == ROW_BROKER);
    CHECK(settings_row_at(&c, &g_ps, 2) == ROW_ADD);
    CHECK(settings_row_at(&c, &g_ps, 4) == ROW_TOUCH);
    CHECK(settings_row_at(&c, &g_ps, 6) == ROW_EXIT);
}

static void t_sound_toggle(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = at_row(&c, ROW_SOUND);
    Actions a = A();
    a.confirm = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_CHANGED);
    CHECK(c.sound == 0);
    settings_handle(&s, &c, &g_ps, &a, 0);
    CHECK(c.sound == 1);
}

static void t_front_touch_toggle(void) {
    AppConfig c;
    config_defaults(&c);
    CHECK(c.front_touch == 1);
    SettingsState s = at_row(&c, ROW_TOUCH);
    Actions a = A();
    a.confirm = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_CHANGED);
    CHECK(c.front_touch == 0);
    settings_handle(&s, &c, &g_ps, &a, 0);
    CHECK(c.front_touch == 1);
}

static void t_dim_cycles(void) {
    AppConfig c;
    config_defaults(&c); /* 300 s */
    SettingsState s = at_row(&c, ROW_DIM);
    Actions a = A();
    a.confirm = true;
    int seen[4];
    for (int i = 0; i < 4; i++) {
        CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_CHANGED);
        seen[i] = c.dim_after_s;
    }
    CHECK(seen[0] == 600 && seen[1] == 0 && seen[2] == 60 && seen[3] == 300);
}

static void t_exit_row(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = at_row(&c, ROW_EXIT);
    Actions a = A();
    a.confirm = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_EXIT);
}

static void t_square_only_on_broker_rows(void) {
    AppConfig c;
    config_defaults(&c);
    Broker b;
    broker_parse("10.0.0.5", &b);
    config_add_broker(&c, &b);
    SettingsState s = at_row(&c, ROW_SOUND);
    Actions a = A();
    a.square = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_NONE);
    CHECK(c.n_brokers == 2);
}

static void t_add_row_requests_ime(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = at_row(&c, ROW_ADD);
    Actions a = A();
    a.confirm = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_NONE);
    CHECK(s.want_ime);
}

static void t_ime_result(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = {.open = true};
    CHECK(settings_ime_result(&s, &c, "10.0.0.9:1884", 0) == SET_CHANGED);
    CHECK(c.n_brokers == 2);
    CHECK(settings_ime_result(&s, &c, "nope", 0) == SET_NONE);
    CHECK(c.n_brokers == 2);
    CHECK(s.toast[0]);
    CHECK(settings_ime_result(&s, &c, "10.0.0.9:1884", 0) == SET_NONE); /* duplicate */
}

static void t_ime_replace_toast(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = {.open = true};
    CHECK(settings_ime_result(&s, &c, "tls://192.168.1.20:1883", 0) == SET_CHANGED);
    CHECK_STR(s.toast, "Now encrypted");
    CHECK(c.n_brokers == 1 && c.brokers[0].tls);
    CHECK(settings_ime_result(&s, &c, "192.168.1.20:1883", 0) == SET_NONE); /* no silent downgrade */
    CHECK(c.brokers[0].tls);
    CHECK_STR(s.toast, "Remove it first to make it unencrypted");
}

static void t_error_texts(void) {
    CHECK(settings_error_text(NETERR_NONE) == NULL);
    CHECK_STR(settings_error_text(NETERR_UNREACHABLE), "Can't reach broker");
    CHECK_STR(settings_error_text(NETERR_KEY), "Key rejected");
    CHECK_STR(settings_error_text(NETERR_TLS), "TLS error");
    CHECK_STR(settings_error_text(NETERR_NO_KEY), "No key: pair this PSV first");
}

static void t_cannot_delete_last(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = at_row(&c, ROW_BROKER);
    Actions a = A();
    a.square = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_NONE);
    CHECK(c.n_brokers == 1);
    CHECK(s.toast[0]);
    CHECK(s.toast_until_ms == 2000);
}

static void t_delete(void) {
    AppConfig c;
    config_defaults(&c);
    Broker b;
    broker_parse("10.0.0.5", &b);
    config_add_broker(&c, &b);
    SettingsState s = {.open = true, .cursor = 2};
    Actions a = A();
    a.square = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_CHANGED);
    CHECK(c.n_brokers == 1);
    CHECK(settings_row_at(&c, &g_ps, s.cursor) != ROW_EXIT);
}

static void t_close(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = {.open = true};
    Actions a = A();
    a.back = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_CLOSED);
    CHECK(!s.open);
    s.open = true;
    a = A();
    a.settings = true;
    CHECK(settings_handle(&s, &c, &g_ps, &a, 0) == SET_CLOSED);
}

static void t_rear_panel_leaves_cursor(void) {
    AppConfig c;
    config_defaults(&c);
    SettingsState s = at_row(&c, ROW_DIM);
    int before = s.cursor;
    Actions a = A();
    a.scroll_lines = 1;
    a.rear_lines = 1;
    settings_handle(&s, &c, &g_ps, &a, 0);
    CHECK(s.cursor == before); /* the rear panel never moves a highlight */
}

static void t_computers(void) {
    AppConfig c;
    config_defaults(&c);
    static Pairs ps;
    memset(&ps, 0, sizeof ps);
    ps.n = 2;
    strcpy(ps.p[0].pid, "1111111111111111"), strcpy(ps.p[0].name, "Studio");
    strcpy(ps.p[1].pid, "2222222222222222"), strcpy(ps.p[1].name, "Laptop");
    for (int i = 0; i < 2; i++) strcpy(ps.p[i].b.host[0], i ? "10.0.0.9" : "10.0.0.2"), ps.p[i].b.n_hosts = 1, ps.p[i].b.port = 1883;
    CHECK(settings_row_count(&c, &ps) == 7); /* 2 computers, pair, sounds, front touch, dim, exit: no broker, no Add broker */
    CHECK(settings_row_at(&c, &ps, 0) == ROW_COMPUTER && settings_row_at(&c, &ps, 1) == ROW_COMPUTER);
    CHECK(settings_row_at(&c, &ps, 2) == ROW_PAIR && settings_row_at(&c, &ps, 3) == ROW_SOUND && settings_row_at(&c, &ps, 6) == ROW_EXIT);
    CHECK(settings_row_index(&c, &ps, ROW_SOUND) == 3);
    SettingsState s = {.open = true, .cursor = 1};
    Actions a = A();
    a.confirm = true;
    CHECK(settings_handle(&s, &c, &ps, &a, 0) == SET_PAIRS && ps.active == 1);
    CHECK(settings_handle(&s, &c, &ps, &a, 0) == SET_NONE); /* in use already: the connection stays */
    strcpy(ps.p[0].b.host[0], "10.0.0.9");
    s.cursor = 0;
    CHECK(settings_handle(&s, &c, &ps, &a, 0) == SET_NONE && ps.active == 1); /* at the same broker: it is here as well */
    strcpy(ps.p[0].b.host[0], "10.0.0.2");
    s.cursor = 1;
    a = A();
    a.square = true;
    CHECK(settings_handle(&s, &c, &ps, &a, 1000) == SET_NONE && ps.n == 2); /* asks first */
    CHECK_STR(s.toast, "Press again to forget Laptop");
    s.cursor = 0;
    CHECK(settings_handle(&s, &c, &ps, &a, 1100) == SET_NONE && ps.n == 2); /* another row: asks again */
    CHECK(settings_handle(&s, &c, &ps, &a, 9000) == SET_NONE && ps.n == 2); /* too late */
    CHECK(settings_handle(&s, &c, &ps, &a, 9500) == SET_PAIRS && ps.n == 1);
    CHECK_STR(ps.p[0].name, "Laptop");
    CHECK_STR(s.toast, "Forgotten; remove it on the computer too");
    a = A();
    a.confirm = true;
    s.cursor = settings_row_index(&c, &ps, ROW_PAIR);
    CHECK(settings_handle(&s, &c, &ps, &a, 0) == SET_PAIR);
    ps.n = MAX_PAIRS;
    s.cursor = settings_row_index(&c, &ps, ROW_PAIR);
    CHECK(settings_handle(&s, &c, &ps, &a, 0) == SET_NONE && s.toast[0]);
}

int main(void) {
    RUN(t_computers);
    RUN(t_rows);
    RUN(t_sound_toggle);
    RUN(t_front_touch_toggle);
    RUN(t_dim_cycles);
    RUN(t_exit_row);
    RUN(t_square_only_on_broker_rows);
    RUN(t_switch_active);
    RUN(t_cursor_bounds);
    RUN(t_add_row_requests_ime);
    RUN(t_ime_result);
    RUN(t_ime_replace_toast);
    RUN(t_error_texts);
    RUN(t_cannot_delete_last);
    RUN(t_delete);
    RUN(t_close);
    RUN(t_rear_panel_leaves_cursor);
    return TEST_RESULT();
}
