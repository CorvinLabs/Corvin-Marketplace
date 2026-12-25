package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonObject;

import java.util.Base64;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/**
 * The voice summary queue of one chat view (no IDE API, so test.sh covers it). One summary is prepared at a time; a request that
 * arrives meanwhile is not dropped: the newest waits and runs next (an older waiting one is replaced). Every request the view marked as
 * pending ends in exactly one answer: {@code audio} with its id, or {@code speakDone} (with the id when there is one) when the speech
 * failed, when voice output was switched off before it ran, or when nothing could be spoken. Mirrors speak() in vscode/src/extension.js.
 */
public final class SpeakQueue {
    /** Turns text into speech; the message of a thrown exception is shown to the person. */
    public interface Tts {
        /** null: another client speaks this turn (the console refused the claim); nothing to play. */
        CorvinClient.Audio speak(String text) throws Exception;
    }

    private final Executor executor;
    private final Consumer<JsonObject> post;
    private final BooleanSupplier voiceOut;
    private final BooleanSupplier autoplay;
    private final Object lock = new Object();
    private boolean speaking;
    private String pendingText;
    private Long pendingId;
    private Long current;               // the id being prepared (released by abandon() if an Error ends the loop)

    public SpeakQueue(Executor executor, Consumer<JsonObject> post, BooleanSupplier voiceOut) {
        this(executor, post, voiceOut, () -> true);
    }

    /** {@code autoplay}: whether a finished summary plays by itself; off, the view still gets it and adds it to the chat as an audio message. */
    public SpeakQueue(Executor executor, Consumer<JsonObject> post, BooleanSupplier voiceOut, BooleanSupplier autoplay) {
        this.executor = executor;
        this.post = post;
        this.voiceOut = voiceOut;
        this.autoplay = autoplay;
    }

    private static JsonObject msg(String type, Long id) {
        JsonObject o = new JsonObject();
        o.addProperty("type", type);
        if (id != null) {
            o.addProperty("id", id);
        }
        return o;
    }

    private void info(String text) {
        JsonObject o = msg("info", null);
        o.addProperty("message", text);
        post.accept(o);
    }

    /** @param tts null when there is no connection: the request is released at once */
    public void request(String text, Long id, Tts tts) {
        if (!voiceOut.getAsBoolean() || text == null || text.isBlank() || tts == null) {
            post.accept(msg("speakDone", id));          // the view marked the summary as pending: release it
            return;
        }
        // The one pending slot holds only the NEWEST waiting request by design (loop() already drops a stale one
        // the same way) - but the request it REPLACES here must still get its own speakDone, or that id's view
        // is left waiting forever (it was told "pending", and this is the only place that id is ever reachable).
        Long replacedId = null;
        boolean startNow;
        synchronized (lock) {
            startNow = !speaking;
            if (startNow) {
                speaking = true;
            } else {
                if (pendingText != null) {
                    replacedId = pendingId;
                }
                pendingText = text;
                pendingId = id;
            }
        }
        if (replacedId != null) {
            post.accept(msg("speakDone", replacedId));
        }
        if (!startNow) {
            return;
        }
        try {
            executor.execute(() -> run(text, id, tts));
        } catch (RuntimeException e) {
            Long droppedPending;
            synchronized (lock) {
                speaking = false;
                droppedPending = pendingText != null ? pendingId : null;
                pendingText = null;
                pendingId = null;
            }
            post.accept(msg("speakDone", id));
            // a request that arrived (and was queued as pending) in the window between this request() releasing
            // the lock above and executor.execute() throwing must not be silently dropped either.
            if (droppedPending != null) {
                post.accept(msg("speakDone", droppedPending));
            }
        }
    }

    private void run(String firstText, Long firstId, Tts tts) {
        boolean ended = false;
        try {
            loop(firstText, firstId, tts);
            ended = true;
        } finally {
            if (!ended) {
                abandon();          // an Error (not an Exception) left the loop: the queue must not stay "speaking" for ever
            }
        }
    }

    /** After an Error: not speaking any more, and the view stops waiting for the summary that was prepared and the one that waited. */
    private void abandon() {
        Long now;
        Long waiting;
        boolean hadWaiting;
        synchronized (lock) {
            speaking = false;
            now = current;
            hadWaiting = pendingText != null;
            waiting = pendingId;
            pendingText = null;
            pendingId = null;
            current = null;
        }
        try {
            post.accept(msg("speakDone", now));
            if (hadWaiting) {
                post.accept(msg("speakDone", waiting));
            }
        } catch (RuntimeException ignored) {
            // the view is gone; the queue is free again either way
        }
    }

    private void loop(String firstText, Long firstId, Tts tts) {
        String text = firstText;
        Long id = firstId;
        while (text != null) {
            synchronized (lock) {
                current = id;
            }
            try {
                CorvinClient.Audio a = tts.speak(text);
                if (a == null) {
                    post.accept(msg("speakDone", id));      // another client of the chat speaks this turn: nothing to play here, nothing to complain about
                } else {
                    JsonObject o = msg("audio", id);
                    o.addProperty("mime", a.mime);
                    o.addProperty("base64", Base64.getEncoder().encodeToString(a.data));
                    o.addProperty("autoplay", autoplay.getAsBoolean());
                    post.accept(o);
                }
            } catch (Exception e) {
                info("Speech output failed: " + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
                JsonObject done = msg("speakDone", id);      // no audio comes for this one: the view stops waiting for it
                done.addProperty("failed", true);
                post.accept(done);
            }
            Long dropped = null;
            boolean drop = false;
            synchronized (lock) {
                if (pendingText != null && voiceOut.getAsBoolean()) {
                    text = pendingText;
                    id = pendingId;
                } else {
                    drop = pendingText != null;         // voice output was switched off while it waited
                    dropped = pendingId;
                    text = null;
                    speaking = false;
                }
                pendingText = null;
                pendingId = null;
            }
            if (drop) {
                post.accept(msg("speakDone", dropped));
            }
        }
    }
}
