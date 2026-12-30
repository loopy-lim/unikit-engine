#include <webkit2/webkit2.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int width, height;

static cairo_status_t output(void *unused, const unsigned char *data, unsigned int len) {
    static size_t remaining = 786432;
    if (len > remaining) return CAIRO_STATUS_WRITE_ERROR;
    remaining -= len;
    return fwrite(data, 1, len, stdout) == len ? CAIRO_STATUS_SUCCESS : CAIRO_STATUS_WRITE_ERROR;
}

static void snapshot(GObject *object, GAsyncResult *result, gpointer unused) {
    cairo_surface_t *surface = webkit_web_view_get_snapshot_finish(WEBKIT_WEB_VIEW(object), result, NULL);
    if (!surface || cairo_surface_get_type(surface) != CAIRO_SURFACE_TYPE_IMAGE ||
        cairo_image_surface_get_width(surface) != width || cairo_image_surface_get_height(surface) != height ||
        cairo_surface_write_to_png_stream(surface, output, NULL) != CAIRO_STATUS_SUCCESS || fflush(stdout))
        _exit(4);
    gtk_main_quit();
}

static void loaded(WebKitWebView *view, WebKitLoadEvent event, gpointer unused) {
    if (event == WEBKIT_LOAD_FINISHED)
        webkit_web_view_get_snapshot(view, WEBKIT_SNAPSHOT_REGION_VISIBLE, WEBKIT_SNAPSHOT_OPTIONS_NONE, NULL, snapshot, NULL);
}

static gboolean failed(WebKitWebView *view, WebKitLoadEvent event, const char *uri, GError *error, gpointer unused) {
    _exit(5);
}

static void resource(WebKitWebView *view, WebKitWebResource *resource, WebKitURIRequest *request, gpointer unused) {
    if (g_strcmp0(webkit_uri_request_get_uri(request), "about:blank")) _exit(6);
}

int main(int argc, char **argv) {
    if (argc != 3) return 1;
    width = atoi(argv[1]);
    height = atoi(argv[2]);
    if (width < 1 || width > 1024 || height < 1 || height > 1024 || width * height > 175000) return 1;
    char html[131073];
    size_t len = fread(html, 1, sizeof html, stdin);
    if (!len || len == sizeof html || !feof(stdin)) return 1;
    html[len] = 0;
    int ready[2];
    if (pipe(ready)) return 2;
    pid_t server = fork();
    if (server < 0) return 2;
    if (!server) {
        close(ready[0]);
        if (dup2(ready[1], STDOUT_FILENO) < 0) _exit(2);
        close(ready[1]);
        execl("/Xvfb", "Xvfb", ":99", "-displayfd", "1", "-nolisten", "tcp", "-screen", "0", "1024x1024x24", NULL);
        _exit(2);
    }
    close(ready[1]);
    FILE *channel = fdopen(ready[0], "r");
    char display[16];
    if (!channel || !fgets(display, sizeof display, channel) || strcmp(display, "99\n")) return 2;
    fclose(channel);
    if (!gtk_init_check(NULL, NULL)) return 2;
    WebKitWebContext *context = webkit_web_context_new_ephemeral();
    webkit_web_context_set_sandbox_enabled(context, TRUE);
    if (!webkit_web_context_get_sandbox_enabled(context)) return 3;
    WebKitSettings *settings = webkit_settings_new();
    webkit_settings_set_enable_javascript(settings, FALSE);
    webkit_settings_set_enable_javascript_markup(settings, FALSE);
    webkit_settings_set_auto_load_images(settings, FALSE);
    webkit_settings_set_enable_media(settings, FALSE);
    webkit_settings_set_allow_file_access_from_file_urls(settings, FALSE);
    webkit_settings_set_allow_universal_access_from_file_urls(settings, FALSE);
    webkit_settings_set_hardware_acceleration_policy(settings, WEBKIT_HARDWARE_ACCELERATION_POLICY_NEVER);
    GtkWidget *window = gtk_offscreen_window_new();
    WebKitWebView *view = g_object_new(WEBKIT_TYPE_WEB_VIEW, "web-context", context, "settings", settings, NULL);
    gtk_widget_set_size_request(GTK_WIDGET(view), width, height);
    gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(view));
    gtk_widget_show_all(window);
    g_signal_connect(view, "load-changed", G_CALLBACK(loaded), NULL);
    g_signal_connect(view, "load-failed", G_CALLBACK(failed), NULL);
    g_signal_connect(view, "resource-load-started", G_CALLBACK(resource), NULL);
    webkit_web_view_load_html(view, html, NULL);
    gtk_main();
    return 0;
}
