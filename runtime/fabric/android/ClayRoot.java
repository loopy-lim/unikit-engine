package dev.unikit.host;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.View;
import android.view.ViewTreeObserver;
import android.widget.FrameLayout;
import com.facebook.react.ReactRootView;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.bridge.UIManager;
import com.facebook.react.bridge.UIManagerListener;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class ClayRoot extends FrameLayout implements ViewTreeObserver.OnPreDrawListener, UIManagerListener {
    private static final HandlerThread THREAD = new HandlerThread("unikit-fabric-clay");
    static { THREAD.start(); }
    private final Handler worker = new Handler(THREAD.getLooper());
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final MountedTree tree = new MountedTree();
    private final ReactRootView surface;
    private UIManager fabric;
    private Bitmap image;
    private String previous;
    private boolean scheduled, dirty;
    private volatile int generation;
    private long handle, revision, waiting;
    private int width, height;
    private int[] buffer;
    private boolean announced;
    private int active;
    private final Runnable tick = () -> render(null, 0, 0, active);

    public static View wrap(View content) {
        if (!(content instanceof ReactRootView)) throw new IllegalStateException("Expected React Native surface");
        return new ClayRoot((ReactRootView) content);
    }

    private ClayRoot(ReactRootView content) {
        super(content.getContext());
        surface = content;
        addView(content, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
    }

    @Override protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        getViewTreeObserver().addOnPreDrawListener(this);
    }

    @Override protected void onDetachedFromWindow() {
        getViewTreeObserver().removeOnPreDrawListener(this);
        if (fabric != null) fabric.removeUIManagerEventListener(this);
        fabric = null;
        tree.clear();
        generation++;
        image = null;
        previous = null;
        scheduled = dirty = false;
        worker.removeCallbacks(tick);
        worker.post(() -> {
            if (handle != 0) UnikitNative.destroy(handle);
            handle = revision = waiting = 0;
            buffer = null;
            announced = false;
        });
        super.onDetachedFromWindow();
    }

    @Override public void willDispatchViewUpdates(UIManager manager) {}
    @Override public void willMountItems(UIManager manager) {}
    @Override public void didScheduleMountItems(UIManager manager) {}

    @Override public void didMountItems(UIManager manager) {
        if (manager == fabric) invalidate();
    }

    @Override public void didDispatchMountItems(UIManager manager) {
        if (manager == fabric && isShown() && tree.moved()) invalidate();
    }

    @Override public boolean onPreDraw() {
        ReactContext context = surface.getCurrentReactContext();
        UIManager manager = context != null && context.hasActiveReactInstance() ? context.getFabricUIManager() : null;
        if (manager != fabric) {
            if (fabric != null) fabric.removeUIManagerEventListener(this);
            fabric = manager;
            if (manager != null) manager.addUIManagerEventListener(this);
        }
        if (fabric == null) {
            postInvalidateOnAnimation();
            return true;
        }
        int w = surface.getWidth(), h = surface.getHeight();
        if (w <= 0 || h <= 0) return true;
        if (scheduled) {
            dirty = true;
            return true;
        }
        String scene = tree.snapshot(surface);
        if (scene.equals(previous)) return true;
        previous = scene;
        scheduled = true;
        int token = generation;
        worker.post(() -> render(scene, w, h, token));
        return true;
    }

    private void open(int w, int h) throws IOException {
        Context context = getContext().getApplicationContext();
        File icu = File.createTempFile("lynx-", ".dat", context.getCacheDir());
        try {
            try (InputStream input = context.getAssets().open("clay/icudtl.dat"); FileOutputStream output = new FileOutputStream(icu)) {
                byte[] chunk = new byte[16384];
                int n;
                while ((n = input.read(chunk)) != -1) output.write(chunk, 0, n);
            }
            File library = new File(context.getApplicationInfo().nativeLibraryDir, "liblynx_clay_windowless.so");
            handle = UnikitNative.create(w, h, "", context.getFilesDir().getAbsolutePath(), library.getAbsolutePath(), icu.getAbsolutePath());
            if (handle == 0) throw new IllegalStateException("Cannot open Clay surface");
        } finally {
            icu.delete();
        }
    }

    private void render(String scene, int w, int h, int token) {
        if (token != generation) return;
        active = token;
        worker.removeCallbacks(tick);
        try {
            String message = "{\"type\":\"tick\"}";
            if (scene != null) {
                if (handle == 0) open(w, h);
                else if (width != w || height != h) UnikitNative.resize(handle, w, h);
                width = w;
                height = h;
                message = "{\"type\":\"commit\",\"revision\":" + (++revision) + ",\"tree\":" + scene + "}";
                waiting = android.os.SystemClock.uptimeMillis() + 15000;
            }
            if (handle == 0) return;
            String reply = UnikitNative.handle(handle, message);
            if (reply != null && !reply.isEmpty()) {
                JSONObject batch = new JSONObject(reply);
                JSONArray events = batch.getJSONArray("events");
                for (int i = 0; i < events.length(); i++) {
                    JSONObject event = events.getJSONObject(i);
                    if ("layout".equals(event.optString("type")) && event.getLong("revision") == revision) {
                        waiting = 0;
                        ui.post(() -> {
                            if (token != generation) return;
                            scheduled = false;
                            if (dirty) { dirty = false; invalidate(); }
                        });
                    }
                }
                if (batch.getBoolean("paint")) {
                    if (buffer == null || buffer.length != width * height) buffer = new int[width * height];
                    if (UnikitNative.pixels(handle, buffer) == buffer.length) {
                        Bitmap next = Bitmap.createBitmap(buffer, width, height, Bitmap.Config.ARGB_8888);
                        if (!announced) {
                            android.util.Log.i("UniKitFabric", "Lynx + Clay frame " + width + "x" + height);
                            announced = true;
                        }
                        ui.post(() -> {
                            if (token != generation || next.getWidth() != surface.getWidth() || next.getHeight() != surface.getHeight()) return;
                            image = next;
                            invalidate();
                        });
                    }
                }
            }
            if (waiting != 0 && android.os.SystemClock.uptimeMillis() > waiting) throw new IllegalStateException("Clay layout timeout");
            worker.postDelayed(tick, waiting == 0 ? 32 : 8);
        } catch (IOException | JSONException error) {
            throw new IllegalStateException("Clay renderer failed", error);
        }
    }

    @Override protected void dispatchDraw(Canvas canvas) {
        if (image == null || image.getWidth() != getWidth() || image.getHeight() != getHeight()) return;
        canvas.drawBitmap(image, 0, 0, null);
        tree.drawWidgets(canvas);
    }
}
