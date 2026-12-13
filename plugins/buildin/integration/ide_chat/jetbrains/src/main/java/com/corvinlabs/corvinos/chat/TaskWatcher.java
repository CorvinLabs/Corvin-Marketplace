package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

/**
 * Task state of every chat (JetBrains host); mirrors vscode/src/tasks.js. The console's own chat shows each chat's background
 * and queued tasks in the sidebar row of that chat, not only for the open one: the open chat is read every 3 s while something
 * is in flight (20 s otherwise), every other chat every 20 s, one request at a time. No IDE API: it runs under test.sh.
 */
public final class TaskWatcher {
    public static final long FAST_MS = 3000;
    public static final long SLOW_MS = 20000;
    public static final long TICK_MS = 5000;
    public static final long RECENT_S = 120;
    static final long GAP_MS = 60;

    /** What the watcher needs from its host. */
    public interface Host {
        CorvinClient client();

        String sid();

        List<String> sids();

        void post(JsonObject msg);

        /** True while the chat can be seen; a hidden tool window is not polled. */
        boolean active();
    }

    private record Summary(int running, int pending, int failed) {
        boolean busy() {
            return running > 0 || pending > 0;
        }
    }

    private final Host host;
    private final ScheduledExecutorService sched;
    private final Executor worker;
    private final LongSupplier clock;
    private final Map<String, Summary> summaries = new HashMap<>();
    private final Map<String, Long> fetchedAt = new HashMap<>();
    private final Set<String> dead = new HashSet<>();
    private ScheduledFuture<?> timer;
    private boolean running;
    private String lastSent = "";
    private String openSid;
    private JsonObject openRes;
    private boolean cycling;
    private boolean again;

    public TaskWatcher(Host host, ScheduledExecutorService sched, Executor worker, LongSupplier clock) {
        this.host = host;
        this.sched = sched;
        this.worker = worker;
        this.clock = clock;
    }

    /** running/pending/recently failed counts from a view=summary answer. */
    static Summary summarise(JsonObject res) {
        long now = res != null && res.has("now") ? res.get("now").getAsLong() : 0;
        int running = 0;
        int pending = 0;
        int failed = 0;
        if (res != null && res.has("tasks")) {
            for (JsonElement e : res.getAsJsonArray("tasks")) {
                JsonObject t = e.getAsJsonObject();
                String status = t.has("status") && t.get("status").isJsonPrimitive() ? t.get("status").getAsString() : "";
                if (status.equals("running")) {
                    running++;
                } else if (status.equals("pending")) {
                    pending++;
                } else if (status.equals("failed") && t.has("ended_at") && t.get("ended_at").isJsonPrimitive()
                        && t.get("ended_at").getAsDouble() > 0 && now - t.get("ended_at").getAsDouble() <= RECENT_S) {
                    failed++;
                }
            }
        }
        return new Summary(running, pending, failed);
    }

    public synchronized void start() {
        if (running) {
            return;
        }
        running = true;
        schedule(0);
    }

    public synchronized void stop() {
        running = false;
        if (timer != null) {
            timer.cancel(false);
        }
        timer = null;
    }

    /** Forget everything cached (a new console, or another chat list). */
    public synchronized void reset() {
        summaries.clear();
        fetchedAt.clear();
        dead.clear();
        lastSent = "";
        openRes = null;
        openSid = null;
    }

    /** Read the open chat now (after a turn ended or a task was cancelled). */
    public synchronized void poke() {
        if (!running) {
            return;
        }
        String open = host.sid();
        if (open != null) {
            fetchedAt.remove(open);
        }
        if (cycling) {
            again = true;           // a cycle is running: it reads the open chat once more when it ends, no second cycle starts
            return;
        }
        schedule(0);
    }

    private synchronized void schedule(long ms) {
        if (!running) {
            return;
        }
        if (timer != null) {
            timer.cancel(false);
        }
        timer = sched.schedule(() -> worker.execute(this::run), ms, TimeUnit.MILLISECONDS);
    }

    private void run() {
        synchronized (this) {
            if (cycling || !running) {
                return;
            }
            cycling = true;
        }
        try {
            cycle();
        } catch (RuntimeException ignored) {
            // the next tick tries again
        } finally {
            long next;
            synchronized (this) {
                cycling = false;
                Summary cur = summaries.get(host.sid());
                boolean redo = again;
                again = false;
                if (redo && host.sid() != null) {
                    fetchedAt.remove(host.sid());
                }
                next = redo ? 0 : cur != null && cur.busy() ? FAST_MS : TICK_MS;
            }
            schedule(next);
        }
    }

    private synchronized boolean due(String sid) {
        Summary cur = summaries.get(sid);
        long every = sid.equals(host.sid()) && cur != null && cur.busy() ? FAST_MS : SLOW_MS;
        Long at = fetchedAt.get(sid);
        return at == null || clock.getAsLong() - at >= every;
    }

    /** Posts the state when it changed: the open chat's tasks (from the last read) and the overview of every chat with work. */
    private void emit(String open) {
        JsonObject msg;
        synchronized (this) {
            JsonObject overview = new JsonObject();
            Map<String, Summary> sorted = new LinkedHashMap<>(summaries);
            for (Map.Entry<String, Summary> e : sorted.entrySet()) {
                Summary s = e.getValue();
                if (s.running() > 0 || s.pending() > 0 || s.failed() > 0) {
                    JsonObject o = new JsonObject();
                    o.addProperty("running", s.running());
                    o.addProperty("pending", s.pending());
                    o.addProperty("failed", s.failed());
                    overview.add(e.getKey(), o);
                }
            }
            JsonObject res = open != null && open.equals(openSid) ? openRes : null;
            String key = open + "|" + (res == null ? "null" : res.get("tasks")) + "|" + overview;
            if (key.equals(lastSent)) {
                return;
            }
            if (res == null && overview.size() == 0 && lastSent.isEmpty()) {
                return;                 // nothing to show, nothing shown before
            }
            lastSent = key;
            msg = new JsonObject();
            msg.addProperty("type", "tasks");
            msg.addProperty("sid", open);
            msg.add("overview", overview);
            if (res != null) {
                msg.add("now", res.get("now"));
                msg.add("tasks", res.get("tasks"));
            }
        }
        host.post(msg);
    }

    private void cycle() {
        CorvinClient client = host.client();
        if (client == null || !host.active()) {
            return;
        }
        String open = host.sid();
        List<String> order = new ArrayList<>();
        if (open != null) {
            order.add(open);
        }
        for (String s : host.sids()) {
            if (!s.equals(open)) {
                order.add(s);
            }
        }
        for (String sid : order) {
            synchronized (this) {
                if (!running) {
                    return;
                }
                if (dead.contains(sid) || !due(sid)) {
                    continue;
                }
            }
            try {
                JsonObject res = client.tasks(sid, 20);
                synchronized (this) {
                    fetchedAt.put(sid, clock.getAsLong());
                    summaries.put(sid, summarise(res));
                    if (sid.equals(open)) {
                        openSid = sid;
                        openRes = res;
                    }
                }
                if (sid.equals(open)) {
                    emit(open);          // the open chat shows at once; the others follow
                }
            } catch (CorvinClient.CorvinException e) {
                synchronized (this) {
                    fetchedAt.put(sid, clock.getAsLong());
                    if (e.status == 404) {
                        dead.add(sid);
                    }
                }
            }
            if (!sid.equals(open)) {
                try {
                    Thread.sleep(GAP_MS);       // one chat at a time, never a burst
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
        emit(open);
    }
}
