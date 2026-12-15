package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonObject;

import java.net.http.WebSocket;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * One chat with a live socket: reconnects with backoff, logs in again on 4401
 * (and after repeated failures, which also reveals a console that is gone),
 * reports 4404 (chat deleted) and sends keepalive pings. Mirrors ChatConnection
 * in shared/client/corvin-client.mjs. All socket state changes happen under
 * this object's lock, so close() cannot race a socket that is just opening.
 */
public final class ChatConnection {
    private final CorvinClient client;
    private final String sid;
    private final ScheduledExecutorService scheduler;
    private final Consumer<JsonObject> onEvent;
    private final Consumer<String> onState;
    /** Why the last login during a reconnect failed; the host shows it when the connection reports "offline". */
    private volatile CorvinClient.CorvinException lastLoginError;

    public CorvinClient.CorvinException lastLoginError() {
        return lastLoginError;
    }
    private final Runnable onGone;

    private WebSocket ws;
    private boolean closed;
    private boolean opening;
    private volatile boolean busy;
    private int attempt;
    private ScheduledFuture<?> ping;
    private ScheduledFuture<?> retry;

    public ChatConnection(CorvinClient client, String sid, ScheduledExecutorService scheduler,
                          Consumer<JsonObject> onEvent, Consumer<String> onState, Runnable onGone)
            throws CorvinClient.CorvinException {
        this.client = client;
        this.sid = CorvinClient.assertSid(sid);
        this.scheduler = scheduler;
        this.onEvent = onEvent;
        this.onState = onState;
        this.onGone = onGone;
    }

    /** True while a turn of this connection is running (sent, or streaming). */
    public boolean isBusy() {
        return busy;
    }

    public String sid() {
        return sid;
    }

    public synchronized boolean connected() {
        return ws != null && !ws.isOutputClosed() && !ws.isInputClosed();
    }

    public void start() throws CorvinClient.CorvinException {
        if (!client.loggedIn()) {
            client.login();
        }
        open();
    }

    private void open() {
        synchronized (this) {
            if (closed || opening || ws != null) {
                return;
            }
            opening = true;
        }
        onState.accept("connecting");
        try {
            client.openSocket(sid, this::event, this::closedWith).whenComplete((w, err) -> {
                boolean abort;
                synchronized (this) {
                    opening = false;
                    abort = err == null && (closed || w.isInputClosed());
                    if (err == null && !abort) {
                        ws = w;
                        if (ping != null) {
                            ping.cancel(false);
                        }
                        ping = scheduler.scheduleWithFixedDelay(() -> sendRaw("{\"type\":\"ping\"}"), 25, 25, TimeUnit.SECONDS);
                    }
                }
                if (err != null) {
                    closedWith(1006);
                } else if (abort) {
                    w.abort();
                }
            });
        } catch (CorvinClient.CorvinException e) {
            synchronized (this) {
                opening = false;
            }
            closedWith(1006);
        }
    }

    private void event(JsonObject ev) {
        String type = ev.has("type") && ev.get("type").isJsonPrimitive() ? ev.get("type").getAsString() : "";
        if (type.equals("ready")) {
            synchronized (this) {
                attempt = 0;
            }
            onState.accept("connected");
        }
        if (type.equals("delta") || type.equals("tool_use") || type.equals("engine") || type.equals("turn_attach")) {
            busy = true;
        }
        if (type.equals("done")) {
            busy = false;
        }
        if (!type.equals("pong")) {
            onEvent.accept(ev);
        }
    }

    private void closedWith(int code) {
        boolean wasClosed;
        synchronized (this) {
            if (ping != null) {
                ping.cancel(false);
                ping = null;
            }
            ws = null;
            wasClosed = closed;
        }
        if (busy) {
            busy = false;
            JsonObject done = new JsonObject();
            done.addProperty("type", "done");
            done.addProperty("interrupted", true);
            onEvent.accept(done);
        }
        if (wasClosed) {
            return;
        }
        if (code == 4404) {
            synchronized (this) {
                closed = true;
            }
            onState.accept("gone");
            onGone.run();
            return;
        }
        onState.accept("reconnecting");
        int tries;
        synchronized (this) {
            tries = attempt;
        }
        if (code == 4401 || tries >= 2) {
            try {
                client.login();
            } catch (CorvinClient.CorvinException e) {
                // the console is gone (unreachable) or answers with an error: either way the chat cannot reconnect by itself, so the
                // view goes to its offline state (Start/Install, or the connection error with Retry) with the reason (lastLoginError)
                lastLoginError = e;
                onState.accept("offline");
            } catch (RuntimeException e) {
                lastLoginError = new CorvinClient.CorvinException("The console returned an unreadable answer", 0, "bad_answer");
                onState.accept("offline");
            }
        }
        synchronized (this) {
            if (closed) {
                return;
            }
            long delay = Math.min(30_000L, 1000L << Math.min(attempt++, 5));
            retry = scheduler.schedule(this::open, delay, TimeUnit.MILLISECONDS);
        }
    }

    private boolean sendRaw(String text) {
        WebSocket w;
        synchronized (this) {
            w = ws;
        }
        if (w == null || w.isOutputClosed()) {
            return false;
        }
        synchronized (w) {
            try {
                w.sendText(text, true).get(10, TimeUnit.SECONDS);
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    public boolean send(String text, boolean voiceOn) {
        String t = text == null ? "" : text;
        if (t.length() > CorvinClient.PROMPT_CHARS) {
            t = t.substring(0, CorvinClient.PROMPT_CHARS);
        }
        if (t.isBlank()) {
            return false;
        }
        JsonObject o = new JsonObject();
        o.addProperty("type", "user");
        o.addProperty("text", t);
        o.addProperty("voice_on", voiceOn);
        busy = true; // before the send, so a history reload cannot slip in while it is in flight
        boolean ok = sendRaw(o.toString());
        if (!ok) {
            busy = false;
        }
        return ok;
    }

    public boolean cancel() {
        return sendRaw("{\"type\":\"cancel\"}");
    }

    public void close() {
        WebSocket w;
        synchronized (this) {
            closed = true;
            if (ping != null) {
                ping.cancel(false);
                ping = null;
            }
            if (retry != null) {
                retry.cancel(false);
                retry = null;
            }
            w = ws;
            ws = null;
        }
        if (w != null) {
            w.sendClose(1000, "").orTimeout(2, TimeUnit.SECONDS).whenComplete((x, e) -> w.abort());
        }
    }
}
