package com.corvinlabs.corvinos.chat;

import com.intellij.openapi.util.TextRange;
import com.intellij.psi.PsiElement;
import com.intellij.psi.PsiElementResolveResult;
import com.intellij.psi.PsiFile;
import com.intellij.psi.PsiPolyVariantReferenceBase;
import com.intellij.psi.ResolveResult;
import org.jetbrains.annotations.NotNull;

/**
 * A Corvin reference (ADR-2351) inside a comment or a plain-text file: Ctrl+click and Go to Declaration land on the knowledge-base
 * file of an entity, or on the named line of a file. Soft (an unknown id is never an error) and poly-variant: two live files carrying one
 * id resolve to both and the IDE lets the person choose - never a guess. The target is derived from the matched text only (ADR-2353
 * rule 4). It never rewrites the text it sits in: rename and bind leave the comment as it is.
 */
public final class KbPsiReference extends PsiPolyVariantReferenceBase<PsiElement> {
    private final KbRefs.Ref ref;

    KbPsiReference(@NotNull PsiElement element, @NotNull TextRange range, @NotNull KbRefs.Ref ref) {
        super(element, range, true);
        this.ref = ref;
    }

    public KbRefs.Ref ref() {
        return ref;
    }

    @Override
    public ResolveResult @NotNull [] multiResolve(boolean incompleteCode) {
        PsiElement el = getElement();
        PsiFile file = el.getContainingFile();
        KbNav nav = KbNav.get(el.getProject());
        nav.touch();
        PsiElement[] targets = nav.targetsFor(ref, file == null ? null : file.getOriginalFile().getVirtualFile());
        if (KbNav.E2E && targets.length > 1) {
            KbNav.LOG.info("CorvinOS nav: " + ref.value + " resolves to " + targets.length + " live files; the IDE asks which one");
        }
        return PsiElementResolveResult.createResults(targets);
    }

    @Override
    public Object @NotNull [] getVariants() {
        return new Object[0];
    }

    @Override
    public PsiElement handleElementRename(@NotNull String newElementName) {
        return getElement();
    }

    @Override
    public PsiElement bindToElement(@NotNull PsiElement element) {
        return getElement();
    }
}
