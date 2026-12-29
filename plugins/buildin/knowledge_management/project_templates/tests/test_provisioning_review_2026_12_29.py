"""Review of 2026-12-29: a project title is data in every file of the plugin scaffold, never syntax or code; the
plugin's type and version are the same everywhere they are stated."""
from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
PLUGDEV = ROOT / "src" / "fragments" / "plugdev" / "files" / "plugin"


def test_every_title_and_id_in_the_scaffold_manifests_is_inside_double_quotes():
    """The host escapes a value for a double-quoted string; needs only PyYAML."""
    for rel in ("plugin.yaml", "panel/surface.yaml"):
        for line in (PLUGDEV / rel).read_text(encoding="utf-8").splitlines():
            if "{{" in line:
                assert re.search(r'"\{\{project\.(id|title)\}\}"', line), f"{rel}: {line}"


def test_type_and_version_agree():
    want = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))["version"]
    manifest = yaml.safe_load((ROOT / "plugin.yaml").read_text(encoding="utf-8"))
    provider = (ROOT / "provider.py").read_text(encoding="utf-8")
    assert manifest["version"] == want
    assert f'    version = "{want}"\n' in provider
    assert f'    version="{want}",\n' in (ROOT / "setup.py").read_text(encoding="utf-8")
    # data only: not `context_retriever`, a process-wide slot type refused on an install with several tenants
    assert manifest["plugin_type"] == "web_surface" and '    plugin_type = "web_surface"\n' in provider


# ── round trip through the host's engine (skipped without a CorvinOS checkout) ─────────────────

TITLES = ['a"b', "x: y # z", '"""+__import__(\'os\')+"""', "one\ntwo", "back\\slash\\", "Übersicht für Größe – 認証",
          "it's", "{{project.id}}", "- [x] &a *b !c", "%d {0}", "</title><script>alert(1)</script>", " sep\x00nul", "yes"]


def _engine():
    # sibling of this checkout, or a CorvinOS that is on the path already (the marketplace conftest adds it)
    for base in [*ROOT.parents, *map(Path, sys.path)]:
        for cand in (base / "CorvinOS", base):
            if (cand / "core" / "projects" / "fragments.py").is_file():
                if str(cand) not in sys.path:
                    sys.path.append(str(cand))
                from core.projects import fragments
                return fragments if hasattr(fragments, "render_file") else None
    return None


@pytest.mark.parametrize("title", TITLES)
def test_a_title_round_trips_through_every_scaffold_file(tmp_path, title):
    F = _engine()
    if F is None:
        pytest.skip("needs a CorvinOS checkout with render_file")
    want = title.translate({ord("\n"): " ", 0x2028: " ", 0: " "})
    ctx = {"project.id": "my-panel", "project.title": title}
    out = {}
    for rel in ("plugin.yaml", "provider.py", "panel/surface.yaml", "panel/index.html", "README.md"):
        out[rel] = F.render_file((PLUGDEV / rel).read_text(encoding="utf-8"), ctx, rel, f"plugin/{rel}")
    man = yaml.safe_load(out["plugin.yaml"])
    assert (man["display_name"], man["console_panel"]["label"], man["plugin_id"]) == (want, want, "my-panel")
    assert set(man) == set(yaml.safe_load((PLUGDEV / "plugin.yaml").read_text(encoding="utf-8")))
    assert yaml.safe_load(out["panel/surface.yaml"])["title"] == want
    assert json.loads(out["panel/surface.yaml"])["title"] == want
    tree = ast.parse(out["provider.py"])
    assert ast.get_docstring(tree, clean=False).startswith(want + " - a CorvinOS plugin")
    values = {t.id: n.value.value for c in tree.body if isinstance(c, ast.ClassDef) for n in c.body
              if isinstance(n, ast.Assign) for t in n.targets}
    assert values["display_name"] == want
    assert not [n for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id == "__import__"]
    assert out["panel/index.html"].count("<script>") == 1 and out["panel/index.html"].count("</title>") == 1
    assert out["README.md"].splitlines()[0] == f"# {want} - plugin and panel"


@pytest.mark.parametrize("title", TITLES)
def test_a_project_planned_and_written_from_the_real_catalogue_has_valid_files(tmp_path, title):
    F = _engine()
    if F is None:
        pytest.skip("needs a CorvinOS checkout with render_file")
    cat = F.load_catalogue(ROOT / "src")
    ctx = {"project.id": "my-panel", "project.title": title, "project.tenant": "_default"}
    ran = []
    plan = F.build_plan(cat, tmp_path / "p", ["core", "claude", "plugdev"], ctx, docs_mode="plain")
    F.apply_plan(plan, tmp_path / "p", ctx, runner=lambda op, _ctx: ran.append(op.action))
    plugin = tmp_path / "p" / "plugin"
    want = title.translate({ord("\n"): " ", 0x2028: " ", 0: " "})
    assert yaml.safe_load((plugin / "plugin.yaml").read_text(encoding="utf-8"))["display_name"] == want
    ast.parse((plugin / "provider.py").read_text(encoding="utf-8"))
    assert (tmp_path / "p" / "CLAUDE.md").read_text(encoding="utf-8").split("\n")[1] == f"# {want} - conventions for Claude Code"
    # planning the same project again finds nothing to change
    again = F.build_plan(cat, tmp_path / "p", ["core", "claude", "plugdev"], ctx, docs_mode="plain", mode="repair")
    assert [o.path for o in again.writes if o.status in ("new", "changed")] == []


@pytest.mark.parametrize("title", TITLES)
def test_an_already_released_template_with_unquoted_values_is_safe_too(title):
    F = _engine()
    if F is None:
        pytest.skip("needs a CorvinOS checkout with render_file")
    old = "id: {{project.id}}\nname: {{project.title}}   # shown\nlist:\n  - {{project.title}}\n  - label: {{project.title}}\n"
    got = yaml.safe_load(F.render_file(old, {"project.id": "p", "project.title": title}, "t", "x.yaml"))
    want = title.translate({ord("\n"): " ", 0x2028: " ", 0: " "})
    assert got == {"id": "p", "name": want, "list": [want, {"label": want}]}


def test_a_title_that_cannot_be_escaped_where_the_template_puts_it_is_refused_or_neutral():
    F = _engine()
    if F is None:
        pytest.skip("needs a CorvinOS checkout with render_file")
    bad = "x\nadmin: true # "
    inline = yaml.safe_load(F.render_file("text: About {{project.title}} here\n", {"project.title": bad}, "t", "x.yml"))
    assert list(inline) == ["text"] and isinstance(inline["text"], str)
    with pytest.raises(F.FragmentError):
        F.render_file("x = {{project.title}} + 1\n", {"project.title": "__import__('os').getpid()"}, "t", "x.py")
    single = F.render_file("a: '{{project.title}}'\n", {"project.title": "it's: \"q\""}, "t", "x.yaml")
    assert yaml.safe_load(single) == {"a": "it's: \"q\""}
