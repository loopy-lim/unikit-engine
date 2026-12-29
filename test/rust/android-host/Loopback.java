package dev.unikit.test;

import android.app.Application;
import android.system.Os;
import android.util.Log;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.FutureTask;
import java.util.concurrent.Semaphore;

public final class Loopback extends Application {
    private static final int PORT = __PORT__;
    private static final Semaphore slots = new Semaphore(16);

    @Override public void onCreate() {
        super.onCreate();
        FutureTask<ServerSocket> start = new FutureTask<>(() ->
                new ServerSocket(PORT, 16, InetAddress.getByName("127.0.0.1")));
        new Thread(start).start();
        try {
            ServerSocket local = start.get();
            Os.setenv("UNIKIT_DESKTOP_XHR_LOOPBACK_PORT", String.valueOf(PORT), true);
            Os.setenv("UNIKIT_DESKTOP_WS_LOOPBACK_PORT", String.valueOf(PORT), true);
            new Thread(() -> accept(local)).start();
        } catch (Exception error) {
            throw new IllegalStateException(error);
        }
    }

    private static void accept(ServerSocket local) {
        try {
            while (!local.isClosed()) {
                Socket client = local.accept();
                if (slots.tryAcquire()) new Thread(() -> connect(client)).start();
                else client.close();
            }
        } catch (IOException error) {
            Log.e("UnikitHost", "Test loopback unavailable", error);
        }
    }

    private static void connect(Socket client) {
        try (Socket app = client; Socket host = new Socket()) {
            host.connect(new InetSocketAddress("10.0.2.2", PORT), 3000);
            new Thread(() -> copy(host, app)).start();
            copy(app, host);
        } catch (IOException error) {
            Log.e("UnikitHost", "Test connection failed", error);
        } finally {
            slots.release();
        }
    }

    private static void copy(Socket source, Socket destination) {
        try (InputStream in = source.getInputStream(); OutputStream out = destination.getOutputStream()) {
            byte[] bytes = new byte[16384];
            for (int n; (n = in.read(bytes)) != -1;) out.write(bytes, 0, n);
        } catch (IOException closed) {
            if (!source.isClosed() && !destination.isClosed()) Log.e("UnikitHost", "Test IO failed", closed);
        }
    }
}
