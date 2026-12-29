package com.corvinlabs.corvinos.chat;

import com.intellij.patterns.PlatformPatterns;
import com.intellij.psi.PsiComment;
import com.intellij.psi.PsiElement;
import com.intellij.psi.PsiPlainText;
import com.intellij.psi.PsiReference;
import com.intellij.psi.PsiReferenceContributor;
import com.intellij.psi.PsiReferenceProvider;
import com.intellij.psi.PsiReferenceRegistrar;
import com.intellij.util.ProcessingContext;
import org.jetbrains.annotations.NotNull;

import java.util.ArrayList;
import java.util.List;

/**
 * Corvin references (ADR-2351) as PSI references in comments of every language and in plain-text files, so Ctrl+hover underlines exactly
 * the reference and Ctrl+click / Go to Declaration follow it. Text of other kinds (string literals, Markdown) is served by
 * {@link KbGotoDeclarationHandler}. What text is a reference is {@link KbRefs}; which links appear is {@link KbNav#linkable} (a bare
 * T-/E-/I- id only when a knowledge base knows it).
 */
public final class KbReferenceContributor extends PsiReferenceContributor {
    @Override
    public void registerReferenceProviders(@NotNull PsiReferenceRegistrar registrar) {
        Provider p = new Provider();
        registrar.registerReferenceProvider(PlatformPatterns.psiElement(PsiComment.class), p);
        registrar.registerReferenceProvider(PlatformPatterns.psiElement(PsiPlainText.class), p);
    }

    static final class Provider extends PsiReferenceProvider {
        @Override
        public PsiReference @NotNull [] getReferencesByElement(@NotNull PsiElement element, @NotNull ProcessingContext context) {
            String text = element.getText();
            if (text == null || text.isEmpty() || text.length() > KbNav.MAX_SCAN_CHARS) {
                return PsiReference.EMPTY_ARRAY;
            }
            KbNav nav = KbNav.get(element.getProject());
            nav.touch();
            List<PsiReference> out = new ArrayList<>();
            for (KbRefs.Ref r : KbRefs.scan(text)) {
                if (nav.linkable(r)) {
                    out.add(new KbPsiReference(element, KbNav.rangeOf(r), r));
                }
            }
            return out.toArray(PsiReference.EMPTY_ARRAY);
        }
    }
}
