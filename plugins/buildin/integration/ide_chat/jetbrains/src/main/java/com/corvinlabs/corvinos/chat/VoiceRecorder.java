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
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/**
 * Records the default microphone with Java Sound and returns 16 kHz mono 16-bit WAV bytes (what the console's speech-to-text takes).
 *
 * <p>Java Sound offers different capture formats on Windows (DirectSound), macOS (CoreAudio) and Linux (ALSA/Pulse): some devices
 * give 16 kHz mono directly, others only 44.1 or 48 kHz, stereo, or big-endian samples. The recorder takes the first format the
 * system supports (the least to convert first) and converts to the target itself. A microphone the system keeps silent (macOS
 * without the microphone permission for the IDE delivers zeros without an error) is reported with where to allow it.
 */
public final class VoiceRecorder {
    /** What the console expects: 16 kHz, mono, 16-bit signed, little-endian. */
    private static final AudioFormat TARGET = new AudioFormat(16_000f, 16, 1, true, false);
    private static final float[] RATES = {16_000f, 32_000f, 44_100f, 48_000f, 22_050f};

    static final String SILENT = "The microphone delivered only silence. Check that the IDE may use the microphone "
            + "(macOS: System Settings > Privacy & Security > Microphone; Windows: Settings > Privacy & security > Microphone) "
            + "and that the microphone is not muted, then try again.";

    private TargetDataLine line;
    private Thread reader;
    private ByteArrayOutputStream pcm;
    private AudioFormat captureFormat;
    private volatile boolean autoStopped;

    /** The capture formats to try, best first: the lowest rate first, mono before stereo, little before big endian. */
    static List<AudioFormat> candidates() {
        List<AudioFormat> out = new ArrayList<>();
        for (float rate : RATES) {
            for (int channels = 1; channels <= 2; channels++) {
                out.add(new AudioFormat(rate, 16, channels, true, false));
                out.add(new AudioFormat(rate, 16, channels, true, true));
            }
        }
        out.sort(java.util.Comparator.comparingDouble(AudioFormat::getSampleRate));   // stable: keeps mono/stereo/endianness order per rate
        return out;
    }

    /** The first candidate the system supports; null when none is (never a guess). */
    static AudioFormat pick(Predicate<AudioFormat> supported) {
        for (AudioFormat f : candidates()) {
            if (supported.test(f)) {
                return f;
            }
        }
        return null;
    }

    private static AudioFormat systemFormat() {
        return pick(f -> {
            try {
                return AudioSystem.isLineSupported(new DataLine.Info(TargetDataLine.class, f));
            } catch (RuntimeException e) {
                return false;
            }
        });
    }

    public static boolean available() {
        return systemFormat() != null;
    }

    public synchronized boolean active() {
        return line != null;
    }

    /** Starts recording. `onLimit` runs (on the reader thread) when maxSeconds is reached. */
    public synchronized void start(int maxSeconds, Runnable onLimit) throws IOException {
        if (line != null) {
            throw new IOException("Already recording");
        }
        AudioFormat fmt = systemFormat();
        if (fmt == null) {
            throw new IOException("The microphone is not available: the system offers no capture format.");
        }
        try {
            TargetDataLine l = (TargetDataLine) AudioSystem.getLine(new DataLine.Info(TargetDataLine.class, fmt));
            l.open(fmt);
            l.start();
            line = l;
        } catch (LineUnavailableException | IllegalArgumentException | SecurityException e) {
            throw new IOException("The microphone is not available: " + e.getMessage(), e);
        }
        captureFormat = fmt;
        pcm = new ByteArrayOutputStream();
        autoStopped = false;
        long limit = (long) Math.max(1, Math.min(600, maxSeconds)) * (long) (fmt.getSampleRate() * fmt.getFrameSize());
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
    // The whole method is synchronized (matching start()/active()/dispose(), all on `this`'s own monitor) -
    // not just the field hand-off: l.close()/r.join() used to run OUTSIDE any lock, so a concurrent start()
    // (also synchronized, but only checking `line != null`) could see the already-nulled field and open a
    // SECOND TargetDataLine while this one was still mid-close, briefly competing for the same microphone.
    public synchronized byte[] stop() throws IOException {
        TargetDataLine l = line;
        Thread r = reader;
        ByteArrayOutputStream out = pcm;
        AudioFormat fmt = captureFormat;
        line = null;
        reader = null;
        pcm = null;
        captureFormat = null;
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
        return finish(data, fmt);
    }

    /** A finished recording in its capture format: too short and pure silence are refused, anything else becomes target WAV bytes. */
    static byte[] finish(byte[] data, AudioFormat fmt) throws IOException {
        if (data.length < fmt.getFrameSize() * (int) (fmt.getSampleRate() / 10)) {
            throw new IOException("The recording is empty. Check the microphone.");
        }
        byte[] mono = convert(data, fmt);
        if (isSilent(mono)) {
            throw new IOException(SILENT);
        }
        return toWav(mono);
    }

    /** True when every sample is zero (16-bit little-endian PCM): a muted device, or a system that withholds the microphone. */
    static boolean isSilent(byte[] pcm16le) {
        for (int i = 0; i + 1 < pcm16le.length; i += 2) {
            if (pcm16le[i] != 0 || pcm16le[i + 1] != 0) {
                return false;
            }
        }
        return true;
    }

    /**
     * 16-bit signed PCM in {@code src} (any channel count, either byte order, any rate) as 16 kHz mono little-endian: the channels are
     * averaged, and each output sample is the mean of the input frames it covers (a box filter, which keeps speech and avoids the
     * worst aliasing when 44.1 or 48 kHz comes down to 16 kHz).
     */
    static byte[] convert(byte[] pcm, AudioFormat src) {
        int ch = Math.max(1, src.getChannels());
        boolean big = src.isBigEndian();
        int frames = pcm.length / (2 * ch);
        if (src.getSampleRate() == TARGET.getSampleRate() && ch == 1 && !big) {
            return pcm;
        }
        double[] mono = new double[frames];
        for (int f = 0; f < frames; f++) {
            double sum = 0;
            for (int c = 0; c < ch; c++) {
                int o = (f * ch + c) * 2;
                int lo = big ? pcm[o + 1] & 0xff : pcm[o] & 0xff;
                int hi = big ? pcm[o] : pcm[o + 1];
                sum += (short) ((hi << 8) | lo);
            }
            mono[f] = sum / ch;
        }
        double ratio = src.getSampleRate() / TARGET.getSampleRate();
        int n = (int) Math.floor(frames / ratio);
        byte[] out = new byte[n * 2];
        for (int i = 0; i < n; i++) {
            int a = (int) Math.floor(i * ratio);
            int b = Math.min(frames, Math.max(a + 1, (int) Math.ceil((i + 1) * ratio)));
            double sum = 0;
            for (int k = a; k < b; k++) {
                sum += mono[k];
            }
            long v = Math.round(sum / (b - a));
            short s = (short) Math.max(Short.MIN_VALUE, Math.min(Short.MAX_VALUE, v));
            out[i * 2] = (byte) s;
            out[i * 2 + 1] = (byte) (s >> 8);
        }
        return out;
    }

    static byte[] toWav(byte[] pcmData) throws IOException {
        ByteArrayOutputStream wav = new ByteArrayOutputStream(pcmData.length + 64);
        try (AudioInputStream in = new AudioInputStream(new ByteArrayInputStream(pcmData), TARGET, pcmData.length / TARGET.getFrameSize())) {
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
        captureFormat = null;
    }
}
