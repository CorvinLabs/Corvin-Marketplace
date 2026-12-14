package com.corvinlabs.corvinos.chat;

import com.intellij.ide.plugins.DynamicPluginListener;
import com.intellij.ide.plugins.IdeaPluginDescriptor;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.util.IconLoader;
import org.jetbrains.annotations.NotNull;

/**
 * Lets the IDE unload this plugin without a restart (uninstall, disable, update from disk).
 *
 * <p>The IDE's new-UI stripe button computes the disabled form of every tool window icon when it is created
 * (ActionButton.updateIcon), and keeps it in a shared icon cache keyed by the original icon. That icon was loaded by this
 * plugin's class loader, and the cache is not emptied when a plugin is unloaded (the unload only detaches the plain icon
 * cache), so it alone kept the class loader alive: "Restart advised - 'CorvinOS' plugin didn't unload fully", with the
 * root path IconUtilKt.iconToDisabledIcon -> CachedImageIcon -> ImageDataByPathLoader.classLoader. Emptying the derived icon
 * caches once the stripe buttons are gone releases it. The IDE does the same on every theme change; the icons are drawn again
 * on demand.
 */
public final class UnloadCleanup implements DynamicPluginListener {
    static final String PLUGIN_ID = "com.corvinlabs.corvinos-chat";

    @Override
    public void beforePluginUnload(@NotNull IdeaPluginDescriptor pluginDescriptor, boolean isUpdate) {
        if (!PLUGIN_ID.equals(pluginDescriptor.getPluginId().getIdString())) {
            return;
        }
        IconLoader.clearCache();
        // the tool windows (and their stripe buttons) are removed after this call, in the same unload step on the EDT: empty the
        // caches again once that step has finished, so a disabled icon made while they were removed is dropped too
        ApplicationManager.getApplication().invokeLater(IconLoader::clearCache, ModalityState.any());
    }
}
