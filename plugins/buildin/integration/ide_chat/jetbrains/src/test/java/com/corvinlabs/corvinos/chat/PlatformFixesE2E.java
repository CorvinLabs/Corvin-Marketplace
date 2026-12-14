package com.corvinlabs.corvinos.chat;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import javax.sound.sampled.AudioFormat;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.function.Predicate;

/**
 * Offline tests for the cross-platform behaviour of the JetBrains host (Windows, macOS, Linux; no IDE, no console, no network):
 * the voice recorder's formats, resampling and silence check, the file name offered in the Save dialog (Windows' reserved names),
 * the places a tool is searched for, and the keyboard shortcut rule. What only a real Windows or macOS can show (the microphone
 * permission prompt, the real Java Sound devices, file locks) is named in docs/PLATFORMS.md, not faked here.
 * Plain main(). Arg 0: the folder that holds the plugin's Java sources (for the plugin.xml pin).
 */
public final class PlatformFixesE2E {
    private static int failures;
    private static int passes;

    private static void check(boolean ok, String what) {
        System.out.println((ok ? "PASS " : "FAIL ") + what);
        if (ok) {
            passes++;
        } else {
            failures++;
        }
    }

    public static void main(String[] args) throws Exception {
        sharedSaveNames();
        voiceFormats();
        voiceConversion();
        voiceSilenceAndEmpty();
        findExecutableOnEverySystem();
        shortcutRule(Path.of(args.length > 0 ? args[0] : "src/main/java/com/corvinlabs/corvinos/chat"));
        System.out.println(failures == 0 ? "PLATFORM FIXES: ALL " + passes + " PASSED" : "PLATFORM FIXES: " + failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }

    /** A file found from the folder the tests run in or one of its parents. */
    private static Path find(String... rels) {
        for (Path d = Path.of("").toAbsolutePath(); d != null; d = d.getParent()) {
            for (String rel : rels) {
                Path f = d.resolve(rel).normalize();
                if (Files.isRegularFile(f)) {
                    return f;
                }
            }
        }
        return null;
    }

    // ---- the Save dialog's file name -------------------------------------------------------------------------------------------

    private static void sharedSaveNames() throws Exception {
        Path f = find("tests/save-name.json", "plugins/buildin/integration/ide_chat/tests/save-name.json", "../tests/save-name.json");
        check(f != null, "the shared save-name case list is found (tests/save-name.json)");
        if (f == null) {
            return;
        }
        JsonArray cases = JsonParser.parseString(Files.readString(f, StandardCharsets.UTF_8)).getAsJsonObject().getAsJsonArray("cases");
        List<String> wrong = new ArrayList<>();
        for (JsonElement e : cases) {
            JsonArray c = e.getAsJsonArray();
            String got = ProjectPaths.saveName(c.get(0).getAsString(), c.get(1).getAsString());
            if (!got.equals(c.get(2).getAsString())) {
                wrong.add(c.get(0) + " " + c.get(1) + " -> \"" + got + "\", want " + c.get(2));
            }
        }
        check(wrong.isEmpty(), "save name: all " + cases.size() + " shared cases (Windows reserved names, trailing dots, separators)" + (wrong.isEmpty() ? "" : " - " + wrong));
        check(ProjectPaths.saveName("x".repeat(130), "").equals("x".repeat(120)), "save name: still cut to 120 characters");
    }

    // ---- the voice recorder ----------------------------------------------------------------------------------------------------

    private static void voiceFormats() {
        AudioFormat all = VoiceRecorder.pick(f -> true);
        check(all != null && all.getSampleRate() == 16_000f && all.getChannels() == 1 && !all.isBigEndian(),
                "recorder: a system that offers everything records 16 kHz mono little-endian, as before");
        AudioFormat only441 = VoiceRecorder.pick(f -> f.getSampleRate() == 44_100f && f.getChannels() == 2 && f.isBigEndian());
        check(only441 != null && only441.getSampleRate() == 44_100f && only441.getChannels() == 2 && only441.isBigEndian(),
                "recorder: a system that only offers 44.1 kHz stereo big-endian is still recorded from");
        Predicate<AudioFormat> mono48 = f -> f.getSampleRate() == 48_000f && f.getChannels() == 1 && !f.isBigEndian();
        check(VoiceRecorder.pick(mono48) != null && VoiceRecorder.pick(mono48).getSampleRate() == 48_000f, "recorder: 48 kHz mono is found");
        check(VoiceRecorder.pick(f -> false) == null, "recorder: no format at all gives null, never a guess");
        AudioFormat low = VoiceRecorder.pick(f -> f.getSampleRate() >= 16_000f && f.getEncoding() == AudioFormat.Encoding.PCM_SIGNED);
        check(low != null && low.getSampleRate() == 16_000f, "recorder: the lowest rate is preferred (least to convert)");
        List<AudioFormat> c = VoiceRecorder.candidates();
        boolean sorted = true;
        for (int i = 1; i < c.size(); i++) {
            sorted &= c.get(i).getSampleRate() >= c.get(i - 1).getSampleRate();
        }
        check(sorted && c.get(0).getSampleRate() == 16_000f && c.stream().allMatch(f -> f.getSampleSizeInBits() == 16 && f.getEncoding() == AudioFormat.Encoding.PCM_SIGNED),
                "recorder: the candidates are 16-bit signed PCM, lowest rate first");
    }

    /** A sine of `hz` with `amp` over `seconds`, in the given capture format. */
    private static byte[] tone(AudioFormat fmt, double hz, double amp, double seconds) {
        int frames = (int) (fmt.getSampleRate() * seconds);
        int ch = fmt.getChannels();
        byte[] out = new byte[frames * ch * 2];
        for (int i = 0; i < frames; i++) {
            short s = (short) Math.round(amp * Math.sin(2 * Math.PI * hz * i / fmt.getSampleRate()));
            for (int k = 0; k < ch; k++) {
                int o = (i * ch + k) * 2;
                if (fmt.isBigEndian()) {
                    out[o] = (byte) (s >> 8);
                    out[o + 1] = (byte) s;
                } else {
                    out[o] = (byte) s;
                    out[o + 1] = (byte) (s >> 8);
                }
            }
        }
        return out;
    }

    private static int peak(byte[] pcm16le) {
        int max = 0;
        for (int i = 0; i + 1 < pcm16le.length; i += 2) {
            max = Math.max(max, Math.abs((short) ((pcm16le[i] & 0xff) | (pcm16le[i + 1] << 8))));
        }
        return max;
    }

    private static int zeroCrossings(byte[] pcm16le) {
        int n = 0;
        short prev = 0;
        for (int i = 0; i + 1 < pcm16le.length; i += 2) {
            short s = (short) ((pcm16le[i] & 0xff) | (pcm16le[i + 1] << 8));
            if (prev < 0 && s >= 0) {
                n++;
            }
            prev = s;
        }
        return n;
    }

    private static void voiceConversion() {
        AudioFormat native16 = new AudioFormat(16_000f, 16, 1, true, false);
        byte[] same = tone(native16, 440, 9000, 1);
        check(java.util.Arrays.equals(VoiceRecorder.convert(same, native16), same), "convert: 16 kHz mono little-endian passes through byte for byte");

        for (AudioFormat src : List.of(new AudioFormat(48_000f, 16, 2, true, true), new AudioFormat(44_100f, 16, 1, true, false),
                new AudioFormat(32_000f, 16, 2, true, false), new AudioFormat(22_050f, 16, 1, true, true))) {
            byte[] in = tone(src, 440, 10_000, 2);
            byte[] out = VoiceRecorder.convert(in, src);
            String name = (int) src.getSampleRate() + " Hz " + (src.getChannels() == 1 ? "mono" : "stereo") + (src.isBigEndian() ? " BE" : " LE");
            int wantSamples = 2 * 16_000;
            check(Math.abs(out.length / 2 - wantSamples) <= 2, "convert " + name + ": two seconds stay two seconds at 16 kHz (" + out.length / 2 + " samples)");
            int p = peak(out);
            check(p > 8_500 && p < 10_500, "convert " + name + ": the volume is kept (peak " + p + " of 10000)");
            int z = zeroCrossings(out);
            check(Math.abs(z - 880) <= 8, "convert " + name + ": the pitch is kept (" + z + " cycles in 2 s, 880 expected)");
        }

        // two different channels are averaged, not just one of them taken
        AudioFormat stereo = new AudioFormat(16_000f, 16, 2, true, false);
        byte[] lr = new byte[16_000 * 4];
        for (int i = 0; i < 16_000; i++) {
            lr[i * 4] = (byte) 4000;          // left 4000 (low byte of 4000 = 0xa0, high byte below)
            lr[i * 4 + 1] = (byte) (4000 >> 8);
            lr[i * 4 + 2] = 0;                // right 0
            lr[i * 4 + 3] = 0;
        }
        int avg = peak(VoiceRecorder.convert(lr, stereo));
        check(avg > 1_900 && avg < 2_100, "convert: stereo is the average of both channels (peak " + avg + " of 2000)");
    }

    private static void voiceSilenceAndEmpty() throws Exception {
        AudioFormat fmt = new AudioFormat(48_000f, 16, 2, true, true);
        byte[] zeros = new byte[48_000 * 4];
        try {
            VoiceRecorder.finish(zeros, fmt);
            check(false, "finish: a recording of pure zeros is refused");
        } catch (IOException e) {
            String m = e.getMessage();
            check(m.contains("silence") && m.contains("macOS") && m.contains("Windows") && m.contains("Microphone"),
                    "finish: pure silence says why and where to allow the microphone on macOS and Windows");
        }
        byte[] quiet = new byte[48_000 * 4];
        for (int i = 0; i < quiet.length; i += 4) {
            quiet[i + 1] = (byte) (i / 4 % 7 - 3);      // a faint noise floor, as a real microphone has
        }
        byte[] wav = VoiceRecorder.finish(quiet, fmt);
        check(wav.length > 44 && wav[0] == 'R' && wav[1] == 'I' && wav[2] == 'F' && wav[3] == 'F', "finish: a quiet but live microphone is a WAV file");
        try {
            VoiceRecorder.finish(new byte[100], fmt);
            check(false, "finish: a recording of a few milliseconds is refused");
        } catch (IOException e) {
            check(e.getMessage().contains("empty"), "finish: an almost empty recording is reported as empty");
        }
        check(VoiceRecorder.isSilent(new byte[3200]) && !VoiceRecorder.isSilent(tone(new AudioFormat(16_000f, 16, 1, true, false), 300, 500, 0.2)),
                "isSilent: zeros are silent, a quiet tone is not");
    }

    // ---- where a tool is searched for --------------------------------------------------------------------------------------------

    private static void touch(Path p, boolean exec) throws IOException {
        Files.createDirectories(p.getParent());
        Files.writeString(p, "x");
        if (exec) {
            p.toFile().setExecutable(true);
        }
    }

    private static void findExecutableOnEverySystem() throws Exception {
        String oldHome = System.getProperty("user.home");
        String oldOs = System.getProperty("os.name");
        Path home = Files.createTempDirectory("corvin-home");
        try {
            System.setProperty("user.home", home.toString());
            // Linux and macOS: a tool installed after a GUI IDE started, or by a package manager, is not on the IDE's PATH
            System.setProperty("os.name", "Mac OS X");
            for (String rel : new String[]{".claude/local", ".npm-global/bin", ".bun/bin", ".volta/bin", ".nix-profile/bin", ".local/bin"}) {
                String tool = "corvintool" + Math.abs(rel.hashCode());
                touch(home.resolve(rel).resolve(tool), true);
                String found = CorvinSetup.findExecutable(tool, "/nonexistent");
                check(found != null && found.equals(home.resolve(rel).resolve(tool).toString()), "find (macOS/Linux): ~/" + rel + " is searched");
            }
            touch(home.resolve("plain-file-no-exec"), false);
            check(CorvinSetup.findExecutable("plain-file-no-exec", "/nonexistent") == null, "find (macOS/Linux): a file without the executable bit is not a tool");

            // Windows: npm's global folder is under %APPDATA%; .cmd and .exe win over the extensionless sh script npm leaves beside them
            System.setProperty("os.name", "Windows 11");
            Path npm = home.resolve("AppData").resolve("Roaming").resolve("npm");
            touch(npm.resolve("corvinwin"), false);
            touch(npm.resolve("corvinwin.cmd"), false);
            String win = CorvinSetup.findExecutable("corvinwin", "/nonexistent");
            check(win != null && win.endsWith("corvinwin.cmd"), "find (Windows): %APPDATA%\\npm is searched and the .cmd comes before the extensionless script");
            touch(home.resolve(".local").resolve("bin").resolve("corvinwin2.exe"), false);
            String exe = CorvinSetup.findExecutable("corvinwin2", "/nonexistent");
            check(exe != null && exe.endsWith("corvinwin2.exe"), "find (Windows): the native installer's ~\\.local\\bin\\*.exe is found");
        } finally {
            System.setProperty("user.home", oldHome);
            System.setProperty("os.name", oldOs);
            try (var walk = Files.walk(home)) {
                walk.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    // ---- keyboard shortcuts ------------------------------------------------------------------------------------------------------

    /**
     * The plugin defines no shortcut of its own: Ctrl+Alt+V and the like belong to IntelliJ (Introduce Variable) on Windows and Linux,
     * and on macOS the same keys are Cmd. A shortcut may only be added with its own entry for the macOS keymaps, never with a bare "ctrl".
     */
    private static void shortcutRule(Path src) throws Exception {
        Path xml = find("src/main/resources/META-INF/plugin.xml", "jetbrains/src/main/resources/META-INF/plugin.xml",
                "plugins/buildin/integration/ide_chat/jetbrains/src/main/resources/META-INF/plugin.xml");
        if (xml == null) {
            xml = src.resolve("../../../../../resources/META-INF/plugin.xml").normalize();
        }
        check(Files.isRegularFile(xml), "plugin.xml is found");
        String s = Files.readString(xml, StandardCharsets.UTF_8);
        boolean has = s.contains("<keyboard-shortcut");
        boolean mac = s.contains("keymap=\"Mac OS X\"") && s.contains("keymap=\"Mac OS X 10.5+\"");
        check(!has || mac, "plugin.xml: any keyboard shortcut has its own macOS keymap entries (Cmd, not Ctrl)");
        check(s.contains("com.intellij.modules.platform") && s.contains("com.intellij.modules.jcef") && !s.contains("com.intellij.modules.python")
                        && !s.contains("com.intellij.modules.java</"),
                "plugin.xml: depends only on the platform and JCEF, so it loads in every PyCharm (and any IDE with JCEF), not only a Professional build");
    }
}
