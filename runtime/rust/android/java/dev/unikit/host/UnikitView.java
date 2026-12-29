package dev.unikit.host;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.Build;
import android.text.InputType;
import android.view.WindowInsets;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import android.view.View;

/** Draws the Rust frame, scaled from logical to physical pixels, and forwards touch to the host. */
final class UnikitView extends View {
    interface Listener {
        void onTouch(MotionEvent event);

        void onSize(int width, int height);

        void onEdit(int tag, String op, String value);

        void onDeleteSurrounding(int tag, int before, int after);
    }

    private final Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final RectF target = new RectF();
    private Bitmap frame;
    private Listener listener;
    private int editor;
    private boolean secure;
    private InputConnection connection;

    UnikitView(Context context) {
        super(context);
        setFocusableInTouchMode(true);
        setClickable(true);
    }

    void setListener(Listener listener) {
        this.listener = listener;
    }

    void keyboard(int tag, boolean password) {
        if (editor == tag && secure == password) return;
        connection = null;
        editor = tag;
        secure = password;
        InputMethodManager ime = getContext().getSystemService(InputMethodManager.class);
        if (tag == 0) {
            ime.hideSoftInputFromWindow(getWindowToken(), 0);
            clearFocus();
        } else {
            requestFocus();
            ime.restartInput(this);
            showKeyboard();
        }
    }

    void showKeyboard() {
        post(() -> {
            if (editor == 0 || !hasWindowFocus()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && getWindowInsetsController() != null) {
                getWindowInsetsController().show(WindowInsets.Type.ime());
            } else {
                getContext().getSystemService(InputMethodManager.class).showSoftInput(this, 0);
            }
        });
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused && editor != 0) showKeyboard();
    }

    @Override public boolean onCheckIsTextEditor() { return editor != 0; }

    @Override public InputConnection onCreateInputConnection(EditorInfo info) {
        if (editor == 0) return null;
        info.inputType = InputType.TYPE_CLASS_TEXT | (secure ? InputType.TYPE_TEXT_VARIATION_PASSWORD : InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        info.imeOptions = EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
        final int tag = editor;
        connection = new BaseInputConnection(this, true) {
            private String composing = "";
            private boolean send(String op, String value) {
                if (this != connection || tag != editor || listener == null) return false;
                listener.onEdit(tag, op, value);
                return true;
            }
            @Override public boolean commitText(CharSequence text, int position) {
                composing = "";
                return send("commit", text.toString());
            }
            @Override public boolean setComposingText(CharSequence text, int position) {
                composing = text.toString();
                return send("compose", composing);
            }
            @Override public boolean finishComposingText() {
                return composing.isEmpty() || commitText(composing, 1);
            }
            @Override public boolean deleteSurroundingText(int before, int after) {
                if (this != connection || tag != editor || listener == null) return false;
                if (before < 0 || after < 0 || before > 64 || after > 64 || !finishComposingText()) return false;
                listener.onDeleteSurrounding(tag, before, after);
                return true;
            }
            @Override public boolean performEditorAction(int action) {
                finishComposingText();
                return send("key", "Enter");
            }
        };
        return connection;
    }

    @Override public boolean onKeyDown(int code, KeyEvent event) {
        if (editor == 0 || listener == null) return super.onKeyDown(code, event);
        String key;
        switch (code) {
            case KeyEvent.KEYCODE_DEL: key = "Backspace"; break;
            case KeyEvent.KEYCODE_FORWARD_DEL: key = "Delete"; break;
            case KeyEvent.KEYCODE_ENTER: key = "Enter"; break;
            case KeyEvent.KEYCODE_DPAD_LEFT: key = "ArrowLeft"; break;
            case KeyEvent.KEYCODE_DPAD_RIGHT: key = "ArrowRight"; break;
            default:
                int scalar = event.getUnicodeChar();
                if (!Character.isValidCodePoint(scalar) || Character.isISOControl(scalar)) return super.onKeyDown(code, event);
                if (connection != null) connection.finishComposingText();
                listener.onEdit(editor, "commit", new String(Character.toChars(scalar)));
                return true;
        }
        if (connection != null) connection.finishComposingText();
        listener.onEdit(editor, "key", key);
        return true;
    }

    void show(int[] pixels, int width, int height) {
        if (frame == null || frame.getWidth() != width || frame.getHeight() != height) {
            frame = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        }
        frame.setPixels(pixels, 0, width, 0, 0, width, height);
        invalidate();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (frame == null) {
            canvas.drawColor(Color.WHITE);
            return;
        }
        target.set(0, 0, getWidth(), getHeight());
        canvas.drawBitmap(frame, null, target, paint);
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        if (listener != null) {
            listener.onTouch(event);
        }
        return true;
    }

    @Override
    protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
        super.onSizeChanged(width, height, oldWidth, oldHeight);
        if (listener != null) {
            listener.onSize(width, height);
        }
    }
}
