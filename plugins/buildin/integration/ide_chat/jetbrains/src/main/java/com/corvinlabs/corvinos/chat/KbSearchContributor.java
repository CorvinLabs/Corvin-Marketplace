package com.corvinlabs.corvinos.chat;

import com.intellij.ide.actions.searcheverywhere.SearchEverywhereContributor;
import com.intellij.ide.actions.searcheverywhere.SearchEverywhereContributorFactory;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.progress.ProgressIndicator;
import com.intellij.openapi.project.Project;
import com.intellij.ui.ColoredListCellRenderer;
import com.intellij.ui.SimpleTextAttributes;
import com.intellij.util.Processor;
import com.intellij.util.concurrency.AppExecutorUtil;
import org.jetbrains.annotations.NotNull;

import javax.swing.JList;
import javax.swing.ListCellRenderer;
import java.util.Locale;

/**
 * The "Corvin KB" tab of Search Everywhere (T-0610, the JetBrains counterpart of VS Code's workspace symbols): knowledge-base entries
 * of the open knowledge bases next to code search. An entry matches when its id starts with the query or its title holds every word of
 * it; only entries whose file is on this machine are listed (selecting one opens that file). Reads the index in memory only.
 *
 * <p>2026.3 marks {@code SearchEverywhereContributor} deprecated in favour of {@code searchEverywhere.itemsProviderFactory}
 * ({@code SeItemsProvider}), a Kotlin-coroutine API of the split-mode frontend/backend. The platform still wraps every legacy contributor
 * into a tab (fourteen bundled plugins register one), and the plugin's floor is since-build 263, so the legacy contributor is used on
 * purpose; the suppression is scoped to this class. Moving to SeItemsProvider is a follow-up listed in jetbrains/README.md.
 */
@SuppressWarnings("deprecation")
public final class KbSearchContributor implements SearchEverywhereContributor<KbNav.Ent> {
    private final Project project;

    KbSearchContributor(Project project) {
        this.project = project;
    }

    public static final class Factory implements SearchEverywhereContributorFactory<KbNav.Ent> {
        @Override
        public @NotNull SearchEverywhereContributor<KbNav.Ent> createContributor(@NotNull AnActionEvent e) {
            return new KbSearchContributor(e.getProject());
        }

        @Override
        public boolean isAvailable(Project project) {
            return project != null;
        }
    }

    @Override
    public @NotNull String getSearchProviderId() {
        return "CorvinOS.KnowledgeBase";
    }

    @Override
    public @NotNull String getGroupName() {
        return "Corvin KB";
    }

    @Override
    public int getSortWeight() {
        return 900;
    }

    @Override
    public boolean showInFindResults() {
        return false;
    }

    @Override
    public boolean isShownInSeparateTab() {
        return true;
    }

    @Override
    public void fetchElements(@NotNull String pattern, @NotNull ProgressIndicator indicator, @NotNull Processor<? super KbNav.Ent> consumer) {
        if (project == null || project.isDisposed()) {
            return;
        }
        String q = pattern.trim().toLowerCase(Locale.ROOT);
        KbNav nav = KbNav.get(project);
        nav.touch();
        if (q.length() < 2) {
            return;
        }
        String[] words = q.split("\\s+");
        int n = 0;
        outer:
        for (KbNav.Kb kb : nav.kbs().values()) {
            for (KbNav.Ent e : kb.ents) {
                indicator.checkCanceled();
                String id = e.id().toLowerCase(Locale.ROOT);
                String title = e.title().toLowerCase(Locale.ROOT);
                boolean all = true;
                for (String w : words) {
                    if (!title.contains(w) && !id.contains(w)) {
                        all = false;
                        break;
                    }
                }
                if (!(id.startsWith(q) || all) || nav.locateKbFile(e) == null) {
                    continue;
                }
                n++;
                if (!consumer.process(e) || n >= 100) {
                    break outer;
                }
            }
        }
        if (KbNav.E2E) {
            KbNav.LOG.info("CorvinOS nav: search everywhere \"" + pattern + "\" -> " + n + " entr" + (n == 1 ? "y" : "ies"));
        }
    }

    @Override
    public boolean processSelectedItem(@NotNull KbNav.Ent selected, int modifiers, @NotNull String searchText) {
        KbNav nav = KbNav.get(project);
        AppExecutorUtil.getAppExecutorService().execute(() -> nav.openEntity(selected, "search everywhere"));
        return true;
    }

    @Override
    public @NotNull ListCellRenderer<? super KbNav.Ent> getElementsRenderer() {
        return new ColoredListCellRenderer<>() {
            @Override
            protected void customizeCellRenderer(@NotNull JList<? extends KbNav.Ent> list, KbNav.Ent value, int index, boolean selected, boolean hasFocus) {
                append(value.id() + "  ", SimpleTextAttributes.REGULAR_BOLD_ATTRIBUTES);
                append(value.title(), SimpleTextAttributes.REGULAR_ATTRIBUTES);
                append("   " + value.project() + " · " + value.type() + " · " + value.status(), SimpleTextAttributes.GRAYED_ATTRIBUTES);
            }
        };
    }
}
