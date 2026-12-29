package com.corvinlabs.corvinos.chat;

import com.intellij.codeInsight.navigation.actions.GotoDeclarationHandler;
import com.intellij.openapi.editor.Editor;
import com.intellij.psi.PsiComment;
import com.intellij.psi.PsiElement;
import com.intellij.psi.PsiFile;
import com.intellij.psi.PsiPlainText;
import com.intellij.psi.util.PsiTreeUtil;

/**
 * Ctrl+click / Go to Declaration on a Corvin reference (ADR-2351) in text that carries no PSI reference of ours: string literals,
 * Markdown, YAML, any language's text outside comments. Comments and plain text are left to {@link KbReferenceContributor} (its range is
 * the reference itself). The reference is the one the grammar finds under the caret on that line; targets as {@link KbNav#targetsFor}.
 */
public final class KbGotoDeclarationHandler implements GotoDeclarationHandler {
    @Override
    public PsiElement[] getGotoDeclarationTargets(PsiElement sourceElement, int offset, Editor editor) {
        if (sourceElement == null || PsiTreeUtil.getParentOfType(sourceElement, PsiComment.class, false) != null
                || PsiTreeUtil.getParentOfType(sourceElement, PsiPlainText.class, false) != null) {
            return null;
        }
        PsiFile file = sourceElement.getContainingFile();
        if (file == null || editor == null) {
            return null;
        }
        CharSequence text = editor.getDocument().getCharsSequence();
        if (!KbNav.scannable(file.getVirtualFile(), text)) {
            return null;
        }
        KbRefs.Ref r = KbNav.refAt(text, offset);
        KbNav nav = KbNav.get(file.getProject());
        nav.touch();
        if (r == null || !nav.linkable(r)) {
            return null;
        }
        PsiElement[] targets = nav.targetsFor(r, file.getOriginalFile().getVirtualFile());
        if (KbNav.E2E) {
            KbNav.LOG.info("CorvinOS nav: go to declaration " + r.value + " -> " + targets.length + " target(s)");
        }
        return targets.length == 0 ? null : targets;
    }
}
