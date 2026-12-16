package com.corvinlabs.corvinos.chat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Pattern;

/**
 * The resolution rules both editors share (Corvin-Knowledge ADR-2351 decisions 4-6, kb_model.Index.resolve) - the Java port of
 * {@code vscode/src/kbresolve.js}, free of IntelliJ classes so {@code jetbrains/test.sh} holds both to ONE case file,
 * {@code tests/kb-nav-resolve-cases.json}. Entities are identified by their key; {@link KbNav} maps keys back to its graph entries.
 */
public final class KbResolve {
    private KbResolve() {
    }

    private static final Pattern PID_RE = Pattern.compile("[a-z0-9][a-z0-9-]{0,27}");

    /** One entity as resolution needs it. */
    public record E(String key, String id, String status) {
    }

    /** One knowledge base's lookups: entries carrying an id (the graph), entries renumbered from an id (the anchor index's former_ids). */
    public record Kb(String project, Function<String, List<E>> byId, Function<String, List<E>> byAlias) {
    }

    /** What a knowledge base answers: its keys, and the former id when they were found through it (null for a live id). */
    public record Hit(String project, List<String> keys, String alias) {
    }

    public record Result(Hit winner, List<Hit> others, boolean ambiguous) {
    }

    /** The facts of a document {@link #contextOrder} orders by (see there). */
    public record Facts(List<String> docKbs, List<String> projectKbs, String repoMapKb, boolean corvinSource, String fromProject,
                        String chatProject) {
    }

    /**
     * The knowledge bases to ask, in order: the KBs whose folder holds the document; registered projects whose folder holds it; the repo
     * map entry's {@code kb} for the document's repository; {@code corvin} for Corvin's own source checkout; the project the reader shows;
     * the chat's project; {@code corvin}. The same as kbresolve.contextOrder.
     */
    public static List<String> contextOrder(Facts f) {
        List<String> order = new ArrayList<>();
        Function<String, Void> add = pid -> {
            if (pid != null && PID_RE.matcher(pid).matches() && !order.contains(pid)) {
                order.add(pid);
            }
            return null;
        };
        if (f != null) {
            if (f.docKbs() != null) {
                f.docKbs().forEach(add::apply);
            }
            if (f.projectKbs() != null) {
                f.projectKbs().forEach(add::apply);
            }
            add.apply(f.repoMapKb());
            if (f.corvinSource()) {
                add.apply("corvin");
            }
            add.apply(f.fromProject());
            add.apply(f.chatProject());
        }
        add.apply("corvin");
        return order;
    }

    /**
     * kb_model.Index.resolve for one knowledge base: the id's entries (superseded twins drop out unless all are), else - only when NO entry
     * carries the id - the entries renumbered FROM it. The live id always wins.
     */
    public static Hit resolveInKb(Kb kb, String id) {
        List<E> hits = kb.byId().apply(id);
        if (hits != null && !hits.isEmpty()) {
            List<String> live = new ArrayList<>();
            List<String> all = new ArrayList<>();
            for (E e : hits) {
                all.add(e.key());
                if (!"superseded".equals(e.status())) {
                    live.add(e.key());
                }
            }
            return new Hit(kb.project(), live.isEmpty() ? all : live, null);
        }
        List<E> alias = kb.byAlias() == null ? null : kb.byAlias().apply(id);
        List<String> keys = new ArrayList<>();
        if (alias != null) {
            for (E e : alias) {
                keys.add(e.key());
            }
        }
        return new Hit(kb.project(), keys, keys.isEmpty() ? null : id);
    }

    /** The first knowledge base of the order that answers wins; every other that answers is named; only one outside the order: it wins. */
    public static Result resolveId(List<Kb> kbs, List<String> order, String id) {
        Map<String, Kb> byProject = new LinkedHashMap<>();
        for (Kb k : kbs) {
            byProject.put(k.project(), k);
        }
        List<String> asked = new ArrayList<>(order);
        for (String p : byProject.keySet()) {
            if (!asked.contains(p)) {
                asked.add(p);
            }
        }
        Hit winner = null;
        List<Hit> others = new ArrayList<>();
        for (String pid : asked) {
            Kb kb = byProject.get(pid);
            if (kb == null) {
                continue;
            }
            Hit h = resolveInKb(kb, id);
            if (h.keys().isEmpty()) {
                continue;
            }
            if (winner == null && order.contains(pid)) {
                winner = h;
            } else {
                others.add(h);
            }
        }
        if (winner == null && !others.isEmpty()) {
            winner = others.remove(0);
        }
        return new Result(winner, others, winner != null && winner.keys().size() > 1);
    }

    /** The lookups of {@link #resolveInKb} from plain lists (the shared case file). */
    public static Kb fromLists(String project, List<E> ents, Map<String, List<String>> former) {
        return new Kb(project, id -> {
            List<E> out = new ArrayList<>();
            for (E e : ents) {
                if (e.id().equals(id)) {
                    out.add(e);
                }
            }
            return out;
        }, id -> {
            List<E> out = new ArrayList<>();
            for (E e : ents) {
                List<String> f = former.get(e.key());
                if (f != null && f.contains(id)) {
                    out.add(e);
                }
            }
            return out;
        });
    }
}
