package com.corvinlabs.corvinos.chat;

import com.intellij.ide.util.PropertiesComponent;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.ui.popup.JBPopupFactory;
import com.intellij.openapi.vcs.IssueNavigationConfiguration;
import com.intellij.openapi.vcs.IssueNavigationLink;
import org.jetbrains.annotations.NotNull;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** The knowledge-base navigation actions of the Tools > CorvinOS menu. */
public final class KbNavActions {
    private KbNavActions() {
    }

    /** The issue-link rule of the preset: knowledge ids in VCS messages -> the console's Knowledge reader. */
    static final String ISSUE_REGEX = "\\b(ADR|CONCEPT|IDEA|PLAN|REVIEW|NOTE)-\\d{3,5}\\b";

    static String readerUrl(String consoleUrl) {
        String base;
        try {
            base = CorvinClient.validateBaseUrl(consoleUrl);
        } catch (CorvinClient.CorvinException e) {
            base = "http://127.0.0.1:8765";
        }
        return base + "/console/app/corvin-knowledge?node=$0";
    }

    /** Reads the projects, graphs, anchor indexes and repo map again (VS Code: "Refresh knowledge-base links"). */
    public static final class Refresh extends AnAction {
        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            Project p = e.getProject();
            if (p != null) {
                KbNav.get(p).refresh("Refresh knowledge-base links");
            }
        }

        @Override
        public @NotNull ActionUpdateThread getActionUpdateThread() {
            return ActionUpdateThread.BGT;
        }
    }

    /**
     * Issue Navigation preset (T-0611): adds ONE rule to this project's VCS issue navigation that turns knowledge ids in commit messages
     * into links to the console's Knowledge reader. It asks before it writes the project setting and never changes an existing rule.
     */
    public static final class AddIssueLinks extends AnAction {
        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            Project p = e.getProject();
            if (p == null) {
                return;
            }
            String url = readerUrl(CorvinSettings.get().data().consoleUrl);
            IssueNavigationConfiguration conf = IssueNavigationConfiguration.getInstance(p);
            for (IssueNavigationLink l : conf.getLinks()) {
                if (ISSUE_REGEX.equals(l.getIssueRegexp())) {
                    Messages.showInfoMessage(p, "This project already links knowledge ids to " + l.getLinkRegexp() + ".", "CorvinOS Issue Links");
                    return;
                }
            }
            int answer = Messages.showYesNoDialog(p, "Add an issue navigation rule to this project's version control settings?\n\n"
                            + "Ids such as ADR-0001 in commit messages then link to " + url.replace("$0", "<id>") + ".",
                    "CorvinOS Issue Links", Messages.getQuestionIcon());
            if (answer != Messages.YES) {
                KbNav.LOG.info("CorvinOS nav: issue links preset declined");
                return;
            }
            List<IssueNavigationLink> links = new ArrayList<>(conf.getLinks());
            links.add(new IssueNavigationLink(ISSUE_REGEX, url));
            conf.setLinks(links);
            KbNav.LOG.info("CorvinOS nav: issue links preset added: " + ISSUE_REGEX + " -> " + url);
            KbNav.get(p).notify("Knowledge ids in commit messages now link to the console's Knowledge reader.");
        }

        @Override
        public @NotNull ActionUpdateThread getActionUpdateThread() {
            return ActionUpdateThread.BGT;
        }
    }

    /** The person's manual pick of the repository an open folder is a checkout of (ADR-2352 decision 5, after remote and folder name). */
    public static final class PickRepository extends AnAction {
        @Override
        public void actionPerformed(@NotNull AnActionEvent e) {
            Project p = e.getProject();
            if (p == null) {
                return;
            }
            KbNav nav = KbNav.get(p);
            List<Path> roots = nav.roots();
            List<String> names = new ArrayList<>();
            for (KbNav.RepoEntry r : nav.repoMap()) {
                names.add(r.name());
            }
            if (roots.isEmpty() || names.isEmpty()) {
                Messages.showInfoMessage(p, names.isEmpty() ? "The console's repo map names no repository yet (Settings of the console)."
                        : "This window has no folder.", "CorvinOS Repository");
                return;
            }
            Path root = roots.get(0);
            JBPopupFactory.getInstance().createPopupChooserBuilder(names)
                    .setTitle("Which repository is " + root.getFileName() + " a checkout of?")
                    .setItemChosenCallback(name -> {
                        PropertiesComponent.getInstance(p).setValue(KbNav.pickKey(root), name);
                        KbNav.LOG.info("CorvinOS nav: " + root + " was picked as a checkout of " + name);
                        nav.refresh("repository picked");
                    })
                    .createPopup().showCenteredInCurrentWindow(p);
        }

        @Override
        public @NotNull ActionUpdateThread getActionUpdateThread() {
            return ActionUpdateThread.BGT;
        }
    }
}
