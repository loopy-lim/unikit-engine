package dev.unikit.host;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.TextView;

/** Single-window host: a 1px WebView for JS plus a full-size view that shows the Rust frame. */
public final class UnikitActivity extends Activity {
    private Host host;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        FrameLayout root = new FrameLayout(this);
        WebView web;
        try {
            web = new WebView(this);
        } catch (RuntimeException e) {
            Log.e(Host.TAG, "FAIL WebView unavailable: " + e);
            TextView text = new TextView(this);
            text.setText("UniKit needs an Android System WebView\n" + e);
            root.addView(text, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT));
            setContentView(root);
            return;
        }
        UnikitView view = new UnikitView(this);
        root.addView(web, new FrameLayout.LayoutParams(1, 1));
        root.addView(view, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            Rect bars = systemBars(insets);
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        host = new Host(this, root, web, view);
        view.setListener(host);
        host.load();
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        if (host != null) host.appearance(config);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (host != null) {
            host.focus(hasFocus);
        }
    }

    @Override
    protected void onDestroy() {
        if (host != null) {
            host.close();
        }
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    private static Rect systemBars(WindowInsets insets) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            android.graphics.Insets bars = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            return new Rect(bars.left, bars.top, bars.right, bars.bottom);
        }
        return new Rect(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
    }
}
