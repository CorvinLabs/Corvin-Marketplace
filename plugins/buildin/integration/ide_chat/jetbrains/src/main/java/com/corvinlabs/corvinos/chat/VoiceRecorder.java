package com.corvinlabs.corvinos.chat;

import javax.sound.sampled.AudioFileFormat;
import javax.sound.sampled.AudioFormat;
import javax.sound.sampled.AudioInputStream;
import javax.sound.sampled.AudioSystem;
import javax.sound.sampled.DataLine;
import javax.sound.sampled.LineUnavailableException;
import javax.sound.sampled.TargetDataLine;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;

/** Records the default microphone with Java Sound: 16 kHz mono 16-bit, returned as WAV bytes. */
public final class VoiceRecorder {
    private static final AudioFormat FORMAT = new AudioFormat(16_000f, 16, 1, true, false);

    private TargetDataLine line;
    private Thread reader;
    private ByteArrayOutputStream pcm;
    private volatile boolean autoStopped;

    public static boolean available() {
        return AudioSystem.isLineSupported(new DataLine.Info(TargetDataLine.class, FORMAT));
    }

    public synchronized boolean active() {
        return line != null;
    }

    /** Starts recording. `onLimit` runs (on the reader thread) when maxSeconds is reached. */
    public synchronized void start(int maxSeconds, Runnable onLimit) throws IOException {
        if (line != null) {
            throw new IOException("Already recording");
        }
        try {
            TargetDataLine l = (TargetDataLine) AudioSystem.getLine(new DataLine.Info(TargetDataLine.class, FORMAT));
            l.open(FORMAT);
            l.start();
            line = l;
        } catch (LineUnavailableException | IllegalArgumentException | SecurityException e) {
            throw new IOException("The microphone is not available: " + e.getMessage(), e);
        }
        pcm = new ByteArrayOutputStream();
        autoStopped = false;
        long limit = (long) Math.max(1, Math.min(600, maxSeconds)) * 32_000L;
        TargetDataLine l = line;
        ByteArrayOutputStream out = pcm;
        reader = new Thread(() -> {
            byte[] buf = new byte[3200];
            while (l.isOpen()) {
                int n = l.read(buf, 0, buf.length);
                if (n <= 0) {
                    break;
                }
                synchronized (out) {
                    out.write(buf, 0, n);
                    if (out.size() >= limit) {
                        autoStopped = true;
                        break;
                    }
                }
            }
            if (autoStopped && onLimit != null) {
                onLimit.run();
            }
        }, "CorvinOS voice recorder");
        reader.setDaemon(true);
        reader.start();
    }

    /**
     * Stops recording and returns a WAV file as bytes, or null when the recording was already
     * claimed by another stop (time limit and Stop button at the same moment).
     */
    public byte[] stop() throws IOException {
        TargetDataLine l;
        Thread r;
        ByteArrayOutputStream out;
        synchronized (this) {
            l = line;
            r = reader;
            out = pcm;
            line = null;
            reader = null;
            pcm = null;
        }
        if (l == null) {
            return null;
        }
        l.stop();
        l.close();
        if (r != null && r != Thread.currentThread()) {
            try {
                r.join(3000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        byte[] data;
        synchronized (out) {
            data = out.toByteArray();
        }
        if (data.length < 3200) {
            throw new IOException("The recording is empty. Check the microphone.");
        }
        return toWav(data);
    }

    static byte[] toWav(byte[] pcmData) throws IOException {
        ByteArrayOutputStream wav = new ByteArrayOutputStream(pcmData.length + 64);
        try (AudioInputStream in = new AudioInputStream(new ByteArrayInputStream(pcmData), FORMAT, pcmData.length / FORMAT.getFrameSize())) {
            AudioSystem.write(in, AudioFileFormat.Type.WAVE, wav);
        }
        return wav.toByteArray();
    }

    public synchronized void dispose() {
        if (line != null) {
            line.stop();
            line.close();
            line = null;
        }
        reader = null;
        pcm = null;
    }
}
