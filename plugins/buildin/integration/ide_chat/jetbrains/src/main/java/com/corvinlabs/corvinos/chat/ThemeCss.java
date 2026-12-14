package com.corvinlabs.corvinos.chat;

import java.util.Map;

/**
 * The chat page's theme variables as one map: the page start turns it into a ":root { ... }" style block, a theme change sends the same map as
 * a {@code themeVars} message. One source, so both always carry exactly the same pairs. No IDE API (test.sh covers it).
 */
public final class ThemeCss {
    private ThemeCss() {
    }

    /** ":root { --name:value;... }" in the map's order. */
    public static String css(Map<String, String> vars) {
        StringBuilder css = new StringBuilder(":root {");
        for (Map.Entry<String, String> e : vars.entrySet()) {
            css.append(e.getKey()).append(':').append(e.getValue()).append(';');
        }
        return css.append('}').toString();
    }
}
