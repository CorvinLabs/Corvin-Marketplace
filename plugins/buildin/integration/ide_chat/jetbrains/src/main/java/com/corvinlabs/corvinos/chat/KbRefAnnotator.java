package com.corvinlabs.corvinos.chat;

import com.intellij.lang.annotation.AnnotationHolder;
import com.intellij.lang.annotation.Annotator;
import com.intellij.lang.annotation.HighlightSeverity;
import com.intellij.openapi.editor.colors.CodeInsightColors;
import com.intellij.openapi.util.TextRange;
import com.intellij.psi.PsiElement;
import com.intellij.psi.PsiFile;
import org.jetbrains.annotations.NotNull;

/**
 * Shows Corvin references (ADR-2351) as links in any file of any language, plain text and unknown file types included: the platform's
 * inactive-hyperlink style on exactly the matched text. Runs once per file (on the file element) and only marks; Ctrl+click is
 * {@link KbReferenceContributor} / {@link KbGotoDeclarationHandler}, the explanation {@link KbDocumentationTargetProvider}.
 */
public final class KbRefAnnotator implements Annotator {
    @Override
    public void annotate(@NotNull PsiElement element, @NotNull AnnotationHolder holder) {
        if (!(element instanceof PsiFile file) || file.getVirtualFile() == null) {
            return;
        }
        CharSequence text = KbNav.textOf(file);
        if (!KbNav.scannable(file.getVirtualFile(), text)) {
            return;
        }
        KbNav nav = KbNav.get(file.getProject());
        nav.touch();
        int n = 0;
        for (KbRefs.Ref r : KbRefs.scan(text.toString())) {
            if (r.end <= text.length() && nav.linkable(r)) {
                holder.newSilentAnnotation(HighlightSeverity.INFORMATION).range(new TextRange(r.start, r.end))
                        .textAttributes(CodeInsightColors.INACTIVE_HYPERLINK_ATTRIBUTES).create();
                n++;
            }
        }
        if (KbNav.E2E) {
            KbNav.LOG.info("CorvinOS nav: marked " + n + " reference(s) in " + file.getVirtualFile().getPath());
        }
    }
}
