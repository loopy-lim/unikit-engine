package dev.unikit.host;

/** Native entry points of libunikit_android.so. Every method must run on the host's Rust thread. */
final class UnikitNative {
    static {
        System.loadLibrary("unikit_android");
    }

    private UnikitNative() {}

    /** @param assets absolute directory backing {@code file:///assets/}, or "" for none */
    static native long create(int width, int height, String assets, String storage, String library, String icu);

    static native void destroy(long handle);

    static native void resize(long handle, int width, int height);

    /** @return response or event JSON, or null when the message produced nothing */
    static native String handle(long handle, String json);

    /** Copies the current opaque 0xAARRGGBB frame into {@code out}; returns the pixel count. */
    static native int pixels(long handle, int[] out);
}
