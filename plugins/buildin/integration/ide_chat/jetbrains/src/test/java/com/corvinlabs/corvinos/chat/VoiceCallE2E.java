package com.corvinlabs.corvinos.chat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The IDE's VoiceCall against a real sandbox console: real socket, real engine, a 16 kHz mono WAV as microphone.
 * Args: console URL (never the live one), speech.wav, expected "delegate" or "smalltalk".
 */
public final class VoiceCallE2E {
    public static void main(String[] args) throws Exception {
        String url = args[0];
        if (java.net.URI.create(url).getPort() == 8765) {
            throw new IllegalStateException("refused: port 8765 is the operator's own console");
        }
        byte[] wav = Files.readAllBytes(Path.of(args[1]));
        byte[] pcm = Arrays.copyOfRange(wav, 44, wav.length);
        CorvinClient client = new CorvinClient(url);
        client.login();
        String sid = client.createSession("voice call test").get("sid").getAsString();
        List<String> delegated = new CopyOnWriteArrayList<>();
        List<String> errors = new CopyOnWriteArrayList<>();
        AtomicInteger played = new AtomicInteger();
        AtomicInteger at = new AtomicInteger();
        VoiceCall call = new VoiceCall(client, sid, new VoiceCall.Listener() {
            @Override
            public void state(String phase, String heard) {
            }

            @Override
            public void delegate(String text) {
                delegated.add(text);
            }

            @Override
            public void error(String message) {
                errors.add(message);
            }
        }, () -> new VoiceCall.Mic() {
            @Override
            public byte[] read() throws IOException {
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    throw new IOException(e);
                }
                int from = at.getAndAdd(3200);
                return from < pcm.length ? Arrays.copyOfRange(pcm, from, Math.min(pcm.length, from + 3200)) : new byte[3200];
            }

            @Override
            public void close() {
            }
        }, new VoiceCall.Speaker() {
            @Override
            public void play(byte[] audio) {
                if (audio.length > 1000 && audio[0] == 'R') {
                    played.incrementAndGet();
                }
            }

            @Override
            public void stop() {
            }
        });
        call.start();
        for (int i = 0; i < 200 && played.get() == 0 && errors.isEmpty(); i++) {
            Thread.sleep(200);
        }
        call.stop();
        client.deleteSession(sid);
        System.out.println("delegated=" + delegated + " played=" + played.get() + " errors=" + errors);
        boolean ok = played.get() > 0 && errors.isEmpty() && delegated.size() == (args[2].equals("delegate") ? 1 : 0);
        System.exit(ok ? 0 : 1);
    }
}
