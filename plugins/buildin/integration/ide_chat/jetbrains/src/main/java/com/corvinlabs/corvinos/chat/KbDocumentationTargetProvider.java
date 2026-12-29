package com.corvinlabs.corvinos.chat;

import com.intellij.model.Pointer;
import com.intellij.openapi.util.text.StringUtil;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.platform.backend.documentation.DocumentationResult;
import com.intellij.platform.backend.documentation.DocumentationTarget;
import com.intellij.platform.backend.documentation.DocumentationTargetProvider;
import com.intellij.platform.backend.presentation.TargetPresentation;
import com.intellij.psi.PsiFile;
import org.jetbrains.annotations.NotNull;

import java.util.ArrayList;
import java.util.List;

/**
 * Quick Documentation (Ctrl+Q, and the hover popup) for a Corvin entity reference (ADR-2351 decision 6): id, type, status and title of
 * the entry that wins, the knowledge base it is in, the other live entries of an ambiguous id, and every other knowledge base that also
 * knows the id. Every text from a knowledge base is escaped and shown as text, never as HTML (ADR-2353 rule 4).
 */
public final class KbDocumentationTargetProvider implements DocumentationTargetProvider {
    @Override
    public @NotNull List<? extends DocumentationTarget> documentationTargets(@NotNull PsiFile file, int offset) {
        CharSequence text = KbNav.textOf(file);
        VirtualFile vf = file.getOriginalFile().getVirtualFile();
        if (!KbNav.scannable(vf, text)) {
            return List.of();
        }
        KbRefs.Ref r = KbNav.refAt(text, offset);
        if (r == null || !KbRefs.isEntity(r)) {
            return List.of();
        }
        KbNav nav = KbNav.get(file.getProject());
        nav.touch();
        if (!nav.linkable(r)) {
            return List.of();
        }
        return List.of(new Target(nav, r, text.subSequence(r.start, r.end).toString(), vf));
    }

    static final class Target implements DocumentationTarget {
        private final KbNav nav;
        private final KbRefs.Ref ref;
        private final String shown;
        private final VirtualFile from;

        Target(KbNav nav, KbRefs.Ref ref, String shown, VirtualFile from) {
            this.nav = nav;
            this.ref = ref;
            this.shown = shown;
            this.from = from;
        }

        @Override
        public @NotNull Pointer<? extends DocumentationTarget> createPointer() {
            return Pointer.hardPointer(this);
        }

        @Override
        public @NotNull TargetPresentation computePresentation() {
            return TargetPresentation.builder(shown).presentation();
        }

        @Override
        public DocumentationResult computeDocumentation() {
            String html = html(nav, ref, shown, from);
            KbNav.LOG.info("CorvinOS nav: documentation for " + shown + " (" + html.length() + " chars)"
                    + (KbNav.E2E ? ": " + KbNav.cut(html, 600) : ""));
            return DocumentationResult.documentation(html);
        }
    }

    private static String esc(String s) {
        return StringUtil.escapeXmlEntities(s == null ? "" : s);
    }

    /** The popup's HTML: structure written here, every KB text escaped. Package-visible for the offline check. */
    static String html(KbNav nav, KbRefs.Ref r, String shown, VirtualFile from) {
        KbNav.Resolution res = nav.resolve(r, from, null);
        StringBuilder b = new StringBuilder("<div class='definition'><pre>").append(esc(shown)).append("</pre></div><div class='content'>");
        if (res.winner() == null) {
            List<String> names = new ArrayList<>();
            for (KbNav.Kb kb : nav.kbs().values()) {
                names.add(kb.title);
            }
            b.append(esc(shown)).append(": unknown in the open knowledge bases");
            b.append(esc(!names.isEmpty() ? " (" + String.join(", ", names) + ")." : nav.lastError() != null ? " (the console could not be read)." : " (not read yet)."));
            return b.append("</div>").toString();
        }
        KbNav.Ent e = res.winner().hits().get(0);
        b.append("<p><b>").append(esc(e.id())).append("</b> · ").append(esc(e.type() + " · " + e.status() + " · " + res.winner().title())).append("</p>");
        b.append("<p>").append(esc(e.title())).append("</p>");
        if (res.ambiguous()) {
            List<String> parts = new ArrayList<>();
            for (KbNav.Ent h : res.winner().hits()) {
                parts.add(h.title() + " (" + h.status() + ")");
            }
            b.append("<p>").append(esc(res.winner().hits().size() + " live entries carry this id in " + res.winner().title() + ": "
                    + String.join("; ", parts) + ". Opening asks which one.")).append("</p>");
        }
        if (res.winner().alias() != null) {
            b.append("<p>").append(esc("renumbered from " + res.winner().alias())).append("</p>");
        }
        if (r.kind.equals("uid") && r.id != null && !r.id.equals(e.id())) {
            b.append("<p>").append(esc("The reference says " + r.id + "; the entry is " + e.id() + " now.")).append("</p>");
        }
        if (!res.others().isEmpty()) {
            List<String> parts = new ArrayList<>();
            for (KbNav.Hits o : res.others()) {
                List<String> hs = new ArrayList<>();
                for (KbNav.Ent h : o.hits()) {
                    hs.add(h.id() + " " + h.title());
                }
                parts.add(o.title() + " (" + String.join("; ", hs) + ")");
            }
            b.append("<p>").append(esc("also in: " + String.join(" · ", parts))).append("</p>");
        }
        return b.append("</div>").toString();
    }
}
