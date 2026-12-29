package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonObject;

import javax.sound.sampled.AudioFormat;
import javax.sound.sampled.AudioInputStream;
import javax.sound.sampled.AudioSystem;
import javax.sound.sampled.DataLine;
import javax.sound.sampled.SourceDataLine;
import javax.sound.sampled.TargetDataLine;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.util.Base64;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * Voice call of one chat: the microphone streams to CorvinOS's local engine, its answers are played here. Plain
 * javax.sound, so it works in every edition of every JetBrains IDE. No echo cancellation: nothing is sent while Corvin
 * speaks (half duplex).
 */
public final class VoiceCall {
    /** What the call tells its chat view. */
    public interface Listener {
        /** phase: off, connecting, listening, thinking, speaking. */
        void state(String phase, String heard);

        /** Send this as a chat message. */
        void delegate(String text);

        void error(String message);
    }

    /** PCM16 mono 16 kHz blocks; null when the source is gone. */
    public interface Mic extends AutoCloseable {
        byte[] read() throws IOException;

        @Override
        void close();
    }

    public interface Speaker {
        /** Plays a WAV and returns when it is over, or at once after stop(). */
        void play(byte[] wav) throws IOException;

        void stop();
    }

    public interface MicSource {
        Mic open() throws IOException;
    }

    private static final long ECHO_TAIL_MS = 400;

    private final CorvinClient client;
    final String sid;
    private final Listener listener;
    private final MicSource micSource;
    private final Speaker speaker;
    private final LinkedBlockingQueue<byte[]> audio = new LinkedBlockingQueue<>();
    private volatile WebSocket socket;
    private volatile Mic mic;
    private volatile boolean closed;
    private volatile boolean playing;
    private volatile boolean hangup;
    private volatile long deafUntil;
    private volatile String heard = "";
    private boolean announced;

    public VoiceCall(CorvinClient client, String sid, Listener listener) {
        this(client, sid, listener, VoiceCall::systemMic, new SystemSpeaker());
    }

    public VoiceCall(CorvinClient client, String sid, Listener listener, MicSource micSource, Speaker speaker) {
        this.client = client;
        this.sid = sid;
        this.listener = listener;
        this.micSource = micSource;
        this.speaker = speaker;
    }

    public boolean closed() {
        return closed;
    }

    /** Connects; blocks until the socket is open. */
    public void start() {
        state("connecting");
        try {
            WebSocket ws = client.openVoiceCall(sid, this::event,
                    code -> fail("The voice call ended unexpectedly. A CorvinOS update or restart may be needed."))
                    .get(20, TimeUnit.SECONDS);
            socket = ws;
            if (closed) {
                ws.abort();
            }
        } catch (Exception e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            fail("The voice call could not connect.");
        }
    }

    /** Has a finished chat answer spoken; the annotated follow-up of the same turn is not repeated. */
    public synchronized void hear(JsonObject result) {
        if (closed || !result.has("text") || !result.get("text").isJsonPrimitive() || truthy(result, "interim")) {
            return;
        }
        String text = result.get("text").getAsString();
        if (!announced && !text.isEmpty()) {
            JsonObject m = new JsonObject();
            m.addProperty("type", "announce");
            m.addProperty("text", text.length() > 20000 ? text.substring(0, 20000) : text);
            WebSocket ws = socket;
            if (ws != null) {
                send(() -> ws.sendText(m.toString(), true).join());
            }
        }
        announced = truthy(result, "annotation_pending");
    }

    public void stop() {
        synchronized (this) {
            if (closed) {
                return;
            }
            closed = true;
        }
        audio.clear();
        speaker.stop();
        Mic m = mic;
        mic = null;
        if (m != null) {
            m.close();
        }
        WebSocket ws = socket;
        if (ws != null) {
            ws.abort();
        }
        heard = "";
        listener.state("off", "");
    }

    private void fail(String message) {
        if (!closed) {
            listener.error(message);
            stop();
        }
    }

    private void state(String phase) {
        if (!closed) {
            listener.state(phase, heard);
        }
    }

    private static boolean truthy(JsonObject o, String key) {
        return o.has(key) && o.get(key).isJsonPrimitive() && o.get(key).getAsBoolean();
    }

    private static String text(JsonObject o, String key) {
        return o.has(key) && o.get(key).isJsonPrimitive() ? o.get(key).getAsString() : "";
    }

    /** One frame at a time: a WebSocket refuses a second send while one is running. */
    private synchronized void send(Runnable write) {
        try {
            write.run();
        } catch (RuntimeException e) {
            if (!closed) {
                fail("The voice call lost its connection.");
            }
        }
    }

    private void event(JsonObject ev) {
        if (closed) {
            return;
        }
        switch (text(ev, "type")) {
            case "ready" -> {
                daemon("corvin-call-mic", this::capture);
                daemon("corvin-call-speaker", this::playback);
                state("listening");
            }
            case "listening" -> state("listening");
            case "transcript" -> {
                String t = text(ev, "text");
                heard = t.length() > 300 ? t.substring(0, 300) : t;
                state("thinking");
            }
            case "delegate" -> {
                String t = text(ev, "text");
                if (!t.isEmpty()) {
                    listener.delegate(t.length() > 20000 ? t.substring(0, 20000) : t);
                }
            }
            case "audio" -> audio.add(Base64.getDecoder().decode(text(ev, "wav")));
            case "hangup" -> hangup = true;
            case "error" -> listener.error(text(ev, "message"));
            default -> {
            }
        }
    }

    private static void daemon(String name, Runnable r) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        t.start();
    }

    private void capture() {
        try (Mic m = micSource.open()) {
            mic = m;
            while (!closed) {
                byte[] block = m.read();
                if (block == null) {
                    fail("The microphone stopped. Check that it is connected and free.");
                    return;
                }
                WebSocket ws = socket;
                if (ws != null && block.length > 0 && !playing && System.currentTimeMillis() >= deafUntil) {
                    send(() -> ws.sendBinary(ByteBuffer.wrap(block), true).join());
                }
            }
        } catch (IOException e) {
            fail("The microphone could not be opened: " + e.getMessage());
        }
    }

    private void playback() {
        try {
            while (!closed) {
                byte[] wav = audio.poll(200, TimeUnit.MILLISECONDS);
                if (wav == null) {
                    if (hangup) {
                        stop();
                    }
                    continue;
                }
                playing = true;
                state("speaking");
                try {
                    speaker.play(wav);
                } catch (IOException e) {
                    listener.error("The answer could not be played: " + e.getMessage());
                } finally {
                    if (audio.isEmpty()) {
                        deafUntil = System.currentTimeMillis() + ECHO_TAIL_MS;
                        playing = false;
                        state("listening");
                    }
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    // ---- the machine's microphone and speaker --------------------------------

    static Mic systemMic() throws IOException {
        for (float rate : new float[]{16000f, 48000f, 44100f}) {
            for (int channels = 1; channels <= 2; channels++) {
                AudioFormat f = new AudioFormat(rate, 16, channels, true, false);
                TargetDataLine line;
                try {
                    if (!AudioSystem.isLineSupported(new DataLine.Info(TargetDataLine.class, f))) {
                        continue;
                    }
                    line = (TargetDataLine) AudioSystem.getLine(new DataLine.Info(TargetDataLine.class, f));
                    line.open(f);
                } catch (Exception e) {
                    continue;
                }
                line.start();
                return new Mic() {
                    private final byte[] buf = new byte[(int) (rate / 10) * f.getFrameSize()];

                    @Override
                    public byte[] read() {
                        int n = line.read(buf, 0, buf.length);
                        return n <= 0 && !line.isOpen() ? null : to16kMono(buf, Math.max(0, n), rate, f.getChannels());
                    }

                    @Override
                    public void close() {
                        line.stop();
                        line.close();
                    }
                };
            }
        }
        throw new IOException("The system offers no capture format.");
    }

    /** PCM16 little endian of any rate, one or two channels, as 16 kHz mono (each output is the mean of its window). */
    static byte[] to16kMono(byte[] in, int length, float rate, int channels) {
        int frames = length / (2 * channels);
        double step = rate / 16000.0;
        byte[] out = new byte[(int) (frames / step) * 2];
        for (int i = 0; i < out.length / 2; i++) {
            int from = (int) (i * step);
            int to = Math.min(frames, Math.max(from + 1, (int) ((i + 1) * step)));
            long sum = 0;
            for (int f = from; f < to; f++) {
                for (int c = 0; c < channels; c++) {
                    int at = (f * channels + c) * 2;
                    sum += (short) ((in[at] & 0xff) | (in[at + 1] << 8));
                }
            }
            int v = (int) (sum / Math.max(1, (to - from) * channels));
            out[i * 2] = (byte) v;
            out[i * 2 + 1] = (byte) (v >> 8);
        }
        return out;
    }

    private static final class SystemSpeaker implements Speaker {
        private volatile boolean stopped;

        @Override
        public void play(byte[] wav) throws IOException {
            try (AudioInputStream in = AudioSystem.getAudioInputStream(new ByteArrayInputStream(wav));
                 SourceDataLine line = AudioSystem.getSourceDataLine(in.getFormat())) {
                line.open(in.getFormat());
                line.start();
                byte[] buf = new byte[4096];
                for (int n; !stopped && (n = in.read(buf)) > 0; ) {
                    line.write(buf, 0, n);
                }
                if (!stopped) {
                    line.drain();
                }
            } catch (javax.sound.sampled.UnsupportedAudioFileException | javax.sound.sampled.LineUnavailableException e) {
                throw new IOException(e.getMessage(), e);
            }
        }

        @Override
        public void stop() {
            stopped = true;
        }
    }
}
