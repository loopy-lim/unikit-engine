package dev.unikit.host;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityManager;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * The Android OS services the RN bundle may use. Every request is JSON from the WebView bridge
 * that the relay already checked; {@link #handle} validates it again on the UI thread before
 * anything runs and answers through {@link Sink}. Nothing here loads URLs, resolves arbitrary
 * intents or changes system settings.
 */
final class Services {
    /** Receives {@code {"id":n,"ok":true,"value":..}}, {@code {"id":n,"ok":false,"error":..}} and {@code {"event":..,"value":..}}. */
    interface Sink {
        void serviceResult(String json);
    }

    static final int MAX_REQUEST = 1024 * 1024;
    private static final String TAG = Host.TAG;
    private static final int MAX_TEXT = 4096;
    private static final int MAX_SHARE = 128 * 1024;
    private static final int MAX_SUBJECT = 500;
    private static final int MAX_TITLE = 200;
    private static final int MAX_CLIPBOARD = 128 * 1024;
    private static final int MAX_PULSES = 64;
    private static final long MAX_PULSE = 10000;
    private static final long MAX_PATTERN = 30000;
    private static final long MAX_OFFSET = 1000000;
    private static final Set<Integer> GRAVITIES = new HashSet<>(Arrays.asList(0, Gravity.CENTER, Gravity.TOP, Gravity.BOTTOM));
    private static final Set<String> RESULT_OPS = new HashSet<>(
            Arrays.asList("share", "accessibilityQuery", "clipboardGet"));
    private static final Set<String> OPS = new HashSet<>(Arrays.asList("toast", "vibrate", "vibrationCancel",
            "announce", "clipboardSet", "share", "accessibilityQuery", "clipboardGet"));

    private final Activity activity;
    private final Sink sink;
    private final Vibrator vibrator;
    private final AccessibilityManager accessibility;
    private final AccessibilityManager.TouchExplorationStateChangeListener explorer;
    // UI thread only.
    private Toast toast;
    private boolean closed;

    Services(Activity activity, Sink sink) {
        this.activity = activity;
        this.sink = sink;
        vibrator = activity.getSystemService(Vibrator.class);
        accessibility = activity.getSystemService(AccessibilityManager.class);
        explorer = enabled -> activity.runOnUiThread(() -> {
            if (!closed) sink.serviceResult(event("touchExplorationDidChange", enabled));
        });
        if (accessibility != null) accessibility.addTouchExplorationStateChangeListener(explorer);
    }

    void close() {
        if (closed) {
            return;
        }
        closed = true;
        if (toast != null) {
            toast.cancel();
            toast = null;
        }
        if (vibrator != null) vibrator.cancel();
        if (accessibility != null) accessibility.removeTouchExplorationStateChangeListener(explorer);
    }

    /** UI thread: runs one relay request; result operations are answered even when refused. */
    void handle(String json) {
        if (closed || json == null || json.length() > MAX_REQUEST) {
            return;
        }
        int id = 0;
        String op = "";
        try {
            JSONObject request = new JSONObject(json);
            id = request.getInt("id");
            op = request.getString("op");
            if (id < 0 || !OPS.contains(op)) throw new IllegalArgumentException("unknown service");
            JSONObject args = request.optJSONObject("args");
            switch (op) {
                case "toast":
                    toast(args);
                    break;
                case "vibrate":
                    vibrate(args);
                    break;
                case "vibrationCancel":
                    if (vibrator != null) vibrator.cancel();
                    break;
                case "share":
                    share(id, args);
                    break;
                case "accessibilityQuery":
                    reply(id, query(args));
                    break;
                case "announce":
                    announce(args);
                    break;
                case "clipboardGet":
                    reply(id, clipboard());
                    break;
                case "clipboardSet":
                    clipboardSet(args);
                    break;
                default:
                    throw new IllegalArgumentException("unknown service");
            }
        } catch (Exception e) {
            Log.w(TAG, "Service refused: " + e.getClass().getSimpleName());
            if (RESULT_OPS.contains(op)) fail(id, e);
        }
    }

    private void reply(int id, Object value) throws JSONException {
        sink.serviceResult(new JSONObject().put("id", id).put("ok", true).put("value", value).toString());
    }

    private void fail(int id, Exception cause) {
        String message = String.valueOf(cause.getMessage());
        try {
            sink.serviceResult(new JSONObject().put("id", id).put("ok", false)
                    .put("error", cause.getClass().getSimpleName() + (message == null ? "" : ": " + message))
                    .toString());
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private static String event(String name, boolean value) {
        try {
            return new JSONObject().put("event", name).put("value", value).toString();
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
    }

    // ------------------------------------------------------------- arguments

    private static String string(JSONObject args, String key, int max, boolean required) throws JSONException {
        if (args == null || !args.has(key) || args.isNull(key)) {
            if (required) throw new IllegalArgumentException("missing " + key);
            return "";
        }
        Object value = args.get(key);
        if (!(value instanceof String) || ((String) value).length() > max) {
            throw new IllegalArgumentException(key + " must be text up to " + max);
        }
        return (String) value;
    }

    private static long whole(Object value, long min, long max, String name) {
        if (!(value instanceof Integer) && !(value instanceof Long)) {
            throw new IllegalArgumentException(name + " must be an integer");
        }
        long number = ((Number) value).longValue();
        if (number < min || number > max) throw new IllegalArgumentException(name + " out of range");
        return number;
    }

    private static long integer(JSONObject args, String key, long min, long max) throws JSONException {
        if (args == null) throw new IllegalArgumentException("missing " + key);
        return whole(args.get(key), min, max, key);
    }

    // --------------------------------------------------------------- services

    private void toast(JSONObject args) throws JSONException {
        String message = string(args, "message", MAX_TEXT, true);
        int duration = (int) whole(args.get("duration"), 0, 1, "duration");
        long gravity = integer(args, "gravity", 0, Gravity.BOTTOM);
        if (!GRAVITIES.contains((int) gravity)) throw new IllegalArgumentException("gravity");
        int x = (int) integer(args, "x", -MAX_OFFSET, MAX_OFFSET);
        int y = (int) integer(args, "y", -MAX_OFFSET, MAX_OFFSET);
        if (toast != null) toast.cancel();
        toast = Toast.makeText(activity, message, duration);
        if (gravity != 0) toast.setGravity((int) gravity, x, y);
        toast.show();
    }

    private void vibrate(JSONObject args) throws JSONException {
        if (args == null || !args.has("pattern")) throw new IllegalArgumentException("missing pattern");
        JSONArray pattern = args.getJSONArray("pattern");
        int length = pattern.length();
        if (length < 1 || length > MAX_PULSES) throw new IllegalArgumentException("pattern length");
        long repeat = whole(args.get("repeat"), -1, length - 1, "repeat");
        long[] timings = new long[length];
        long total = 0;
        for (int i = 0; i < length; i++) {
            timings[i] = whole(pattern.get(i), 0, MAX_PULSE, "pattern timing");
            total += timings[i];
        }
        if (total > MAX_PATTERN) throw new IllegalArgumentException("pattern too long");
        if (vibrator == null || !vibrator.hasVibrator()) return;
        if (total == 0) return;
        if (length == 1 && repeat < 0) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createOneShot(timings[0], VibrationEffect.DEFAULT_AMPLITUDE));
            } else {
                vibrator.vibrate(timings[0]);
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createWaveform(timings, (int) repeat));
        } else {
            vibrator.vibrate(timings, (int) repeat);
        }
    }

    private void share(int id, JSONObject args) throws JSONException {
        String message = string(args, "message", MAX_SHARE, true);
        if (message.isEmpty()) throw new IllegalArgumentException("empty share text");
        String subject = string(args, "subject", MAX_SUBJECT, false);
        String title = string(args, "title", MAX_TITLE, false);
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, message);
        if (!subject.isEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, subject);
        CharSequence caption = title.isEmpty() ? activity.getApplicationInfo().loadLabel(activity.getPackageManager()) : title;
        activity.startActivity(Intent.createChooser(send, caption));
        reply(id, new JSONObject().put("action", "sharedAction"));
    }

    private Object query(JSONObject args) throws JSONException {
        switch (string(args, "query", 16, true)) {
            case "reduceMotion":
                return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                        ? !ValueAnimator.areAnimatorsEnabled() : animatorScale() <= 0f;
            case "touchExploration":
                return accessibility != null && accessibility.isTouchExplorationEnabled();
            case "highTextContrast":
                return enabled("high_text_contrast_enabled");
            case "invertColors":
                return enabled("accessibility_display_inversion_enabled");
            case "grayscale":
                return enabled("accessibility_display_daltonizer_enabled")
                        && secureInt("accessibility_display_daltonizer", -1) == 0
                        || secureInt("accessibility_display_saturation_level", -1) == 0;
            case "service":
                return accessibility != null && !accessibility.getEnabledAccessibilityServiceList(
                        AccessibilityServiceInfo.FEEDBACK_SPOKEN).isEmpty();
            case "timeout": {
                long timeout = integer(args, "timeout", 0, Integer.MAX_VALUE);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && accessibility != null) {
                    return (long) accessibility.getRecommendedTimeoutMillis((int) timeout,
                            AccessibilityManager.FLAG_CONTENT_TEXT | AccessibilityManager.FLAG_CONTENT_CONTROLS);
                }
                return timeout;
            }
            default:
                throw new IllegalArgumentException("query");
        }
    }

    private float animatorScale() {
        try {
            return Settings.Global.getFloat(activity.getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1f);
        } catch (RuntimeException e) {
            return 1f;
        }
    }

    private boolean enabled(String key) {
        return secureInt(key, 0) == 1;
    }

    private int secureInt(String key, int fallback) {
        try {
            return Settings.Secure.getInt(activity.getContentResolver(), key, fallback);
        } catch (RuntimeException e) {
            return fallback;
        }
    }

    private void announce(JSONObject args) throws JSONException {
        String message = string(args, "message", MAX_TEXT, true);
        if (accessibility == null || !accessibility.isEnabled()) return;
        AccessibilityEvent event = AccessibilityEvent.obtain(AccessibilityEvent.TYPE_ANNOUNCEMENT);
        event.getText().add(message);
        accessibility.sendAccessibilityEvent(event);
    }

    private String clipboard() {
        ClipboardManager manager = activity.getSystemService(ClipboardManager.class);
        ClipData data = manager == null ? null : manager.getPrimaryClip();
        if (data == null || data.getItemCount() == 0) return "";
        // Text only: coerceToText would open other apps' content providers for URI items.
        CharSequence text = data.getItemAt(0).getText();
        if (text == null) return "";
        if (text.length() > MAX_CLIPBOARD) throw new IllegalArgumentException("Clipboard text too long");
        return text.toString();
    }

    private void clipboardSet(JSONObject args) throws JSONException {
        ClipboardManager manager = activity.getSystemService(ClipboardManager.class);
        if (manager != null) manager.setPrimaryClip(ClipData.newPlainText(null, string(args, "value", MAX_CLIPBOARD, true)));
    }
}
