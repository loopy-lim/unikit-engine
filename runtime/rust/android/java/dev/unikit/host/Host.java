package dev.unikit.host;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.res.AssetManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.TimeUnit;

/**
 * Glues the three runtimes together: an off-screen WebView runs the RN bundle in a dedicated
 * worker, the Rust thread owns {@code unikit_mobile::Mobile}, and the UI thread shows pixels
 * and forwards touch. Nothing is loaded from the network: every request is answered from APK
 * assets or blocked.
 */
final class Host implements UnikitView.Listener {
    static final String TAG = "UnikitHost";
    static final String JS_TAG = "UnikitJS";
    static final String ORIGIN = "https://unikit.local/";
    private static final String WEB_ASSETS = "unikit/";
    private static final long READY_TIMEOUT_MS = TimeUnit.SECONDS.toMillis(20);
    private static final int MAX_MESSAGE = 8 * 1024 * 1024;
    private static final int LOG_FRAMES = 8;
    private static final int LOG_EVENTS = 40;
    private static final String CSP = "default-src 'none'; script-src https://unikit.local; "
            + "worker-src https://unikit.local; connect-src 'none'; ";

    private final Activity activity;
    private final FrameLayout root;
    private final WebView web;
    private final Services services;
    private final UnikitView view;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private static final class ClayThread {
        static final HandlerThread INSTANCE = new HandlerThread("unikit-clay");
        static { INSTANCE.start(); }
    }

    private final File library;
    private final HandlerThread rustThread;
    private final Handler rust;
    private final ConcurrentLinkedQueue<int[]> buffers = new ConcurrentLinkedQueue<>();
    private final Object wheelLock = new Object();
    private float density;
    private float wheelX, wheelY, wheelDx, wheelDy;
    private boolean wheelQueued;

    // UI thread only.
    private boolean jsReady, started;
    private volatile boolean closed, failed;
    private int logicalWidth, logicalHeight, viewWidth, viewHeight;
    private Runnable alarm, watchdog;
    private long loadedAt;
    private boolean pressed, dragging;
    private float downX, downY, lastX, lastY;
    private int touchSlop, events;

    // Rust thread only.
    private long mobile;
    private int[] scratch;
    private int frameWidth, frameHeight, frames;
    private String assetsDir;

    Host(Activity activity, FrameLayout root, WebView web, UnikitView view) {
        this.activity = activity;
        this.root = root;
        this.web = web;
        this.view = view;
        this.density = activity.getResources().getDisplayMetrics().density;
        this.touchSlop = ViewConfiguration.get(activity).getScaledTouchSlop();
        library = new File(activity.getApplicationInfo().nativeLibraryDir, "liblynx_clay_windowless.so");
        if (library.isFile()) {
            rustThread = null;
            rust = new Handler(ClayThread.INSTANCE.getLooper());
        } else {
            rustThread = new HandlerThread("unikit-rust");
            rustThread.start();
            rust = new Handler(rustThread.getLooper());
        }
        services = new Services(activity, json -> {
            if (!closed && !failed) {
                web.evaluateJavascript("window.__unikitDeliverService(" + JSONObject.quote(json) + ")", null);
            }
        });
        configureWebView();
    }

    void load() {
        loadedAt = SystemClock.elapsedRealtime();
        Log.i(TAG, "LOAD " + ORIGIN + "index.html api=" + Build.VERSION.SDK_INT);
        watchdog = () -> fail("WebView did not start within " + READY_TIMEOUT_MS + " ms");
        ui.postDelayed(watchdog, READY_TIMEOUT_MS);
        web.loadUrl(ORIGIN + "index.html");
    }

    void appearance(Configuration config) {
        if (!started || closed) return;
        boolean dark = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        deliver("{\"type\":\"appearance\",\"dark\":" + dark + "}");
    }

    void focus(boolean active) {
        if (started) {
            deliver("{\"type\":\"focus\",\"active\":" + active + "}");
        }
    }

    void close() {
        if (closed) {
            return;
        }
        closed = true;
        services.close();
        if (alarm != null) {
            ui.removeCallbacks(alarm);
        }
        if (watchdog != null) {
            ui.removeCallbacks(watchdog);
        }
        rust.post(() -> {
            if (mobile != 0) {
                UnikitNative.destroy(mobile);
                mobile = 0;
            }
        });
        web.removeJavascriptInterface("__unikitNative");
        web.destroy();
        if (rustThread != null) rustThread.quitSafely();
    }

    // ---------------------------------------------------------------- WebView

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void configureWebView() {
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setDomStorageEnabled(false);
        settings.setGeolocationEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(false);
        }
        web.setBackgroundColor(Color.BLACK);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                WebResourceResponse response = "GET".equals(request.getMethod()) ? serve(url) : null;
                if (response == null) {
                    Log.w(TAG, "BLOCKED " + request.getMethod() + " " + url);
                    return missing();
                }
                return response;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Log.w(TAG, "BLOCKED navigation " + request.getUrl());
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    fail("Page load failed: " + error.getDescription());
                } else {
                    Log.e(TAG, "FAIL resource " + request.getUrl() + " " + error.getDescription());
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Log.i(TAG, "PAGE " + url);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                Log.i(JS_TAG, "console." + message.messageLevel() + " " + message.message()
                        + " @" + message.sourceId() + ":" + message.lineNumber());
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, android.webkit.JsResult result) {
                Log.w(JS_TAG, "suppressed alert " + message);
                result.cancel();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, android.webkit.JsResult result) {
                Log.w(JS_TAG, "suppressed confirm " + message);
                result.cancel();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                    android.webkit.JsPromptResult result) {
                Log.w(JS_TAG, "suppressed prompt " + message);
                result.cancel();
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "__unikitNative");
    }

    /** Serves the fixed set of host files from APK assets; every other URL is refused. */
    private WebResourceResponse serve(String url) {
        if (!url.startsWith(ORIGIN)) {
            return null;
        }
        String path = url.substring(ORIGIN.length());
        int query = path.indexOf('?');
        if (query >= 0) {
            path = path.substring(0, query);
        }
        String mime;
        switch (path) {
            case "index.html":
                mime = "text/html";
                break;
            case "relay.js":
            case "worker.js":
            case "services.js":
            case "bridge.js":
            case "app.bundle.js":
                mime = "application/javascript";
                break;
            default:
                return null;
        }
        try {
            InputStream body = activity.getAssets().open(WEB_ASSETS + path);
            WebResourceResponse response = new WebResourceResponse(mime, "utf-8", body);
            if ("worker.js".equals(path)) {
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Security-Policy", CSP);
                response.setResponseHeaders(headers);
            }
            return response;
        } catch (IOException e) {
            Log.e(TAG, "FAIL asset " + path + ": " + e);
            return null;
        }
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private final class Bridge {
        @JavascriptInterface
        public void post(String json) {
            if (json == null) {
                return;
            }
            if (json.length() > MAX_MESSAGE) {
                ui.post(() -> fail("JS message exceeds 8 MiB"));
                return;
            }
            rust.post(() -> process(json));
        }

        @JavascriptInterface
        public void wake(double delay) {
            ui.post(() -> scheduleWake(delay));
        }

        @JavascriptInterface
        public void log(String text) {
            Log.i(JS_TAG, text);
        }

        @JavascriptInterface
        public void ready() {
            ui.post(() -> {
                if (jsReady) {
                    return;
                }
                jsReady = true;
                Log.i(TAG, "JS ready in " + (SystemClock.elapsedRealtime() - loadedAt) + " ms");
                start();
            });
        }

        @JavascriptInterface
        public void service(String json) {
            if (closed || failed || json == null || json.length() > Services.MAX_REQUEST) return;
            ui.post(() -> {
                if (!closed && !failed) services.handle(json);
            });
        }

        @JavascriptInterface
        public int apiLevel() {
            return Build.VERSION.SDK_INT;
        }

        @JavascriptInterface
        public String systemVersion() {
            return Build.VERSION.RELEASE;
        }

        @JavascriptInterface
        public boolean dark() {
            return (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                    == Configuration.UI_MODE_NIGHT_YES;
        }
    }

    // -------------------------------------------------------------- lifecycle

    private void start() {
        if (started || closed || failed || !jsReady || viewWidth == 0 || viewHeight == 0) {
            return;
        }
        started = true;
        if (watchdog != null) {
            ui.removeCallbacks(watchdog);
        }
        logicalWidth = (int) (viewWidth / density);
        logicalHeight = (int) (viewHeight / density);
        final int w = logicalWidth, h = logicalHeight;
        Log.i(TAG, "START logical " + w + "x" + h + " density " + density);
        rust.post(() -> {
            if (closed) {
                return;
            }
            try {
                assetsDir = extractAssets();
                File icu = new File(activity.getFilesDir(), "clay-icudtl.dat");
                if (library.isFile()) {
                    File staged = File.createTempFile("icu", ".dat", activity.getFilesDir());
                    try {
                        copyTree(activity.getAssets(), "clay/icudtl.dat", staged);
                        if (!staged.renameTo(icu)) throw new IOException("Cannot install Clay ICU data");
                    } finally {
                        staged.delete();
                    }
                }
                mobile = UnikitNative.create(w, h, assetsDir == null ? "" : assetsDir, activity.getFilesDir().getAbsolutePath(),
                        library.getAbsolutePath(), icu.getAbsolutePath());
                if (library.isFile()) rust.post(this::pumpClay);
            } catch (RuntimeException | IOException e) {
                ui.post(() -> fail("Rust create " + w + "x" + h + ": " + e.getMessage()));
                return;
            }
            scratch = new int[w * h];
            frameWidth = w;
            frameHeight = h;
            String assets = assetsDir;
            ui.post(() -> {
                Log.i(TAG, "RUST ready assets=" + assets);
                deliverStart(w, h);
                appearance(activity.getResources().getConfiguration());
            });
        });
        ui.post(this::logView);
    }

    @Override
    public void onSize(int width, int height) {
        if (width <= 0 || height <= 0) {
            return;
        }
        viewWidth = width;
        viewHeight = height;
        density = activity.getResources().getDisplayMetrics().density;
        if (!started) {
            start();
            return;
        }
        final int w = (int) (width / density), h = (int) (height / density);
        if (w == logicalWidth && h == logicalHeight) {
            return;
        }
        logicalWidth = w;
        logicalHeight = h;
        pressed = dragging = false;
        Log.i(TAG, "RESIZE logical " + w + "x" + h);
        rust.post(() -> {
            if (closed || mobile == 0) {
                return;
            }
            UnikitNative.resize(mobile, w, h);
            scratch = new int[w * h];
            frameWidth = w;
            frameHeight = h;
            ui.post(() -> deliver("{\"type\":\"size\",\"width\":" + w + ",\"height\":" + h
                    + ",\"scale\":" + density + "}"));
        });
        ui.post(this::logView);
    }

    private void logView() {
        int[] location = new int[2];
        view.getLocationOnScreen(location);
        Log.i(TAG, "VIEW " + viewWidth + "x" + viewHeight + " at " + location[0] + "," + location[1]
                + " density " + density + " logical " + logicalWidth + "x" + logicalHeight);
    }

    private void fail(String message) {
        if (failed || closed) {
            return;
        }
        failed = true;
        if (watchdog != null) {
            ui.removeCallbacks(watchdog);
        }
        if (alarm != null) {
            ui.removeCallbacks(alarm);
        }
        Log.e(TAG, "FAIL " + message);
        web.evaluateJavascript("window.__unikitDeliverClose && window.__unikitDeliverClose()", null);
        TextView text = new TextView(activity);
        text.setText("UniKit host failed\n" + message);
        text.setTextColor(Color.WHITE);
        text.setBackgroundColor(0xff8b1a1a);
        text.setPadding(24, 24, 24, 24);
        root.addView(text, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT));
    }

    // ------------------------------------------------------------- JS -> Rust

    /** Rust thread: applies one JS message and publishes the resulting frame and events. */
    private void process(String json) {
        if (closed || mobile == 0) {
            return;
        }
        long began = SystemClock.elapsedRealtime();
        final String[] response = new String[1];
        try {
            response[0] = UnikitNative.handle(mobile, json);
        } catch (RuntimeException e) {
            final String reason = e.getMessage();
            Log.e(TAG, "FAIL Rust rejected message: " + reason);
            ui.post(() -> fail("Rust rejected message: " + reason));
            return;
        }
        final String out = response[0];
        if (out != null) {
            ui.post(() -> deliver(out));
        }
        if (out != null && !isType(out, "storage") && !isType(out, "network")
                && !isType(out, "imageSize") && !isType(out, "animation")) publish(json, out, began);
    }

    private void pumpClay() {
        if (closed || failed || mobile == 0) return;
        long began = SystemClock.elapsedRealtime();
        try {
            String batch = UnikitNative.handle(mobile, "{\"type\":\"tick\"}");
            if (batch != null) {
                if (new JSONObject(batch).getBoolean("paint")) publish(null, null, began);
                ui.post(() -> deliver(batch));
            }
            rust.postDelayed(this::pumpClay, 16);
        } catch (RuntimeException | JSONException error) {
            ui.post(() -> fail("Clay: " + error.getMessage()));
        }
    }

    private void publish(String json, String out, long began) {
        int count = scratch == null ? 0 : UnikitNative.pixels(mobile, scratch);
        if (count == 0) {
            return;
        }
        int[] buffer = buffers.poll();
        if (buffer == null || buffer.length < count) {
            buffer = new int[count];
        }
        System.arraycopy(scratch, 0, buffer, 0, count);
        final int[] pixels = buffer;
        final int w = frameWidth, h = frameHeight;
        if (frames < LOG_FRAMES || frames % 100 == 0) {
            Log.i(TAG, "FRAME #" + frames + " " + w + "x" + h + " " + describe(pixels, count)
                    + " " + (SystemClock.elapsedRealtime() - began) + "ms");
        }
        frames++;
        if (out != null && isType(out, "layout")) {
            describeClickables(json, out, frames);
        }
        ui.post(() -> {
            if (!closed) {
                view.show(pixels, w, h);
            }
            buffers.offer(pixels);
        });
    }

    private static String describe(int[] pixels, int count) {
        HashMap<Integer, Integer> tally = new HashMap<>();
        for (int i = 0; i < count; i++) {
            tally.merge(pixels[i], 1, Integer::sum);
        }
        List<Map.Entry<Integer, Integer>> top = new ArrayList<>(tally.entrySet());
        top.sort((a, b) -> Integer.compare(b.getValue(), a.getValue()));
        StringBuilder text = new StringBuilder("colors=" + top.size());
        for (int i = 0; i < Math.min(3, top.size()); i++) {
            text.append(' ').append(String.format("#%06x", top.get(i).getKey() & 0xffffff))
                    .append(':').append(top.get(i).getValue() * 100 / count).append('%');
        }
        return text.toString();
    }

    private static boolean isType(String json, String type) {
        try {
            return type.equals(new JSONObject(json).optString("type"));
        } catch (JSONException e) {
            return false;
        }
    }

    private static void describeClickables(String commit, String layout, int frame) {
        if (frame > 6) {
            return;
        }
        try {
            Set<Integer> tags = new HashSet<>();
            collect(new JSONObject(commit).getJSONArray("tree"), tags);
            JSONArray boxes = new JSONObject(layout).getJSONArray("boxes");
            for (int i = 0; i < boxes.length(); i++) {
                JSONArray box = boxes.getJSONArray(i);
                int tag = box.getInt(0);
                if (tags.contains(tag)) {
                    Log.i(TAG, "CLICKABLE #" + frame + " tag=" + tag + " box=[" + box.getDouble(1)
                            + "," + box.getDouble(2) + "," + box.getDouble(3) + "," + box.getDouble(4) + "]");
                }
            }
        } catch (JSONException e) {
            Log.w(TAG, "CLICKABLE parse failed: " + e);
        }
    }

    private static void collect(JSONArray nodes, Set<Integer> tags) throws JSONException {
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject node = nodes.getJSONObject(i);
            JSONObject props = node.optJSONObject("props");
            if (props != null && props.optBoolean("onClick")) {
                tags.add(node.getInt("tag"));
            }
            collect(node.getJSONArray("children"), tags);
        }
    }

    private static String abbreviate(String json) {
        return json.length() <= 200 ? json : json.substring(0, 200) + "...(" + json.length() + " chars)";
    }

    // ------------------------------------------------------------- Rust -> JS

    /** UI thread: hands one Rust response or host event to the bridge. */
    private void deliver(String json) {
        if (closed || failed) {
            return;
        }
        boolean privateEvent;
        try {
            JSONObject message = new JSONObject(json);
            if (message.has("keyboard")) view.keyboard(message.optInt("keyboard", 0), message.optBoolean("secure"));
            privateEvent = message.has("inputs") || "clay".equals(message.optString("type")) || "storage".equals(message.optString("type"))
                    || "network".equals(message.optString("type"));
        } catch (JSONException error) {
            fail("Invalid Rust event");
            return;
        }
        if (!privateEvent && (events < LOG_EVENTS || events % 200 == 0)) {
            Log.i(TAG, "EVENT " + abbreviate(json));
        }
        events++;
        web.evaluateJavascript("window.__unikitDeliver(" + JSONObject.quote(json) + ")", null);
    }

    private void deliverStart(int width, int height) {
        if (closed || failed) {
            return;
        }
        Log.i(TAG, "EVENT start " + width + "x" + height + " @" + density);
        web.evaluateJavascript("window.__unikitDeliverStart(" + width + "," + height + "," + density + ")", null);
    }

    private void scheduleWake(double delay) {
        if (alarm != null) {
            ui.removeCallbacks(alarm);
            alarm = null;
        }
        if (delay < 0 || closed) {
            return;
        }
        alarm = () -> {
            alarm = null;
            if (!closed && !failed) {
                web.evaluateJavascript("window.__unikitDeliverTick()", null);
            }
        };
        ui.postDelayed(alarm, Math.max(1L, (long) Math.ceil(delay)));
    }

    // ------------------------------------------------------------------ touch

    @Override
    public void onTouch(MotionEvent event) {
        if (!started || closed) {
            return;
        }
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                pressed = event.getPointerCount() == 1;
                dragging = false;
                downX = lastX = event.getX();
                downY = lastY = event.getY();
                break;
            case MotionEvent.ACTION_MOVE:
                if (!pressed) {
                    break;
                }
                if (event.getPointerCount() != 1) {
                    pressed = dragging = false;
                    break;
                }
                float x = event.getX(), y = event.getY();
                if (!dragging && Math.hypot(x - downX, y - downY) > touchSlop) {
                    dragging = true;
                }
                if (dragging && (x != lastX || y != lastY)) {
                    queueWheel(x, y, x - lastX, y - lastY);
                }
                lastX = x;
                lastY = y;
                break;
            case MotionEvent.ACTION_UP:
                if (pressed && !dragging) {
                    tap(event.getX(), event.getY());
                }
                pressed = dragging = false;
                break;
            case MotionEvent.ACTION_CANCEL:
                pressed = dragging = false;
                break;
            default:
                break;
        }
    }

    private float logicalX(float x) {
        return x * logicalWidth / viewWidth;
    }

    private float logicalY(float y) {
        return y * logicalHeight / viewHeight;
    }

    @Override public void onEdit(int tag, String op, String value) {
        if (closed || failed || value.length() > 1048576) return;
        String json = "{\"type\":\"editor\",\"tag\":" + tag + ",\"op\":" + JSONObject.quote(op) + ",\"value\":" + JSONObject.quote(value) + "}";
        rust.post(() -> process(json));
    }

    @Override public void onDeleteSurrounding(int tag, int before, int after) {
        if (closed || failed) return;
        if (rustThread != null) {
            for (int i = 0; i < before; i++) onEdit(tag, "key", "Backspace");
            for (int i = 0; i < after; i++) onEdit(tag, "key", "Delete");
            return;
        }
        String json = "{\"type\":\"deleteSurrounding\",\"tag\":" + tag + ",\"before\":" + before + ",\"after\":" + after + "}";
        rust.post(() -> process(json));
    }

    private void tap(float x, float y) {
        final String json = "{\"type\":\"click\",\"x\":" + logicalX(x) + ",\"y\":" + logicalY(y) + "}";
        Log.i(TAG, "TAP " + json);
        rust.post(() -> process(json));
    }

    /** Coalesces move events so a slow frame cannot build a backlog of wheel messages. */
    private void queueWheel(float x, float y, float dx, float dy) {
        synchronized (wheelLock) {
            wheelX = logicalX(x);
            wheelY = logicalY(y);
            wheelDx += logicalX(dx);
            wheelDy += logicalY(dy);
            if (wheelQueued) {
                return;
            }
            wheelQueued = true;
        }
        rust.post(() -> {
            float px, py, ddx, ddy;
            synchronized (wheelLock) {
                px = wheelX;
                py = wheelY;
                ddx = wheelDx;
                ddy = wheelDy;
                wheelDx = wheelDy = 0;
                wheelQueued = false;
            }
            if (ddx == 0 && ddy == 0) {
                return;
            }
            // Finger moves down -> content moves down -> offset shrinks; Rust takes offset deltas.
            final String json = "{\"type\":\"wheel\",\"point\":[" + px + "," + py + "],\"delta\":["
                    + (-ddx) + "," + (-ddy) + "]}";
            Log.i(TAG, "DRAG " + json);
            process(json);
        });
    }

    // ----------------------------------------------------------------- assets

    /** Rust thread: extracts bundled app assets so the renderer can open real files. */
    private String extractAssets() {
        AssetManager manager = activity.getAssets();
        String source = WEB_ASSETS + "assets";
        try {
            String[] entries = manager.list(source);
            if (entries == null || entries.length == 0) {
                return null;
            }
            long stamp;
            try {
                stamp = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).lastUpdateTime;
            } catch (android.content.pm.PackageManager.NameNotFoundException e) {
                throw new IOException("Package info unavailable", e);
            }
            File dir = new File(activity.getFilesDir(), "unikit-assets-" + stamp);
            File target = new File(dir, "assets");
            File marker = new File(dir, ".complete");
            if (!marker.exists()) {
                deleteLegacy(dir.getName());
                copyTree(manager, source, target);
                if (!marker.createNewFile()) {
                    throw new IOException("Cannot mark " + dir);
                }
            }
            return target.isDirectory() ? target.getAbsolutePath() : null;
        } catch (IOException e) {
            Log.w(TAG, "Assets unavailable: " + e);
            return null;
        }
    }

    private void deleteLegacy(String keep) {
        File[] siblings = activity.getFilesDir().listFiles();
        if (siblings == null) {
            return;
        }
        for (File file : siblings) {
            if (!file.getName().equals(keep) && file.getName().startsWith("unikit-assets-")) {
                deleteRecursively(file);
            }
        }
    }

    private static void deleteRecursively(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursively(child);
            }
        }
        file.delete();
    }

    private static void copyTree(AssetManager manager, String path, File target) throws IOException {
        String[] children = manager.list(path);
        if (children != null && children.length > 0) {
            if (!target.isDirectory() && !target.mkdirs()) {
                throw new IOException("Cannot create " + target);
            }
            for (String child : children) {
                copyTree(manager, path + "/" + child, new File(target, child));
            }
            return;
        }
        try (InputStream in = manager.open(path); FileOutputStream out = new FileOutputStream(target)) {
            byte[] chunk = new byte[64 * 1024];
            int read;
            while ((read = in.read(chunk)) > 0) {
                out.write(chunk, 0, read);
            }
        } catch (FileNotFoundException e) {
            throw new IOException("Missing asset " + path, e);
        }
    }
}
