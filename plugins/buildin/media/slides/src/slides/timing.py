"""The slide's media timing, as PowerPoint writes it: every medium gets its player node (``p:video`` or
``p:audio``), a click on it starts and pauses it, and nothing plays by itself."""
from __future__ import annotations

from itertools import count

from pptx.oxml import parse_xml
from pptx.oxml.ns import nsdecls, qn

_START = '<p:stCondLst><p:cond delay="0"/></p:stCondLst>'
_SLIDE = "<p:tgtEl><p:sldTgt/></p:tgtEl>"


def _player(kind: str, shape_id: int, ids) -> str:
    return (f'<p:{kind}><p:cMediaNode vol="80000"><p:cTn id="{next(ids)}" fill="hold" display="0">'
            f'<p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn>'
            f'<p:tgtEl><p:spTgt spid="{shape_id}"/></p:tgtEl></p:cMediaNode></p:{kind}>')


def _command(command: str, preset: int, node_type: str, shape_id: int, ids) -> str:
    """One media command, in the shape PowerPoint writes them."""
    effect, behaviour = next(ids), next(ids)
    return (f'<p:par><p:cTn id="{effect}" presetID="{preset}" presetClass="mediacall" presetSubtype="0" fill="hold" '
            f'nodeType="{node_type}">{_START}<p:childTnLst><p:cmd type="call" cmd="{command}"><p:cBhvr>'
            f'<p:cTn id="{behaviour}" dur="1" fill="hold"/><p:tgtEl><p:spTgt spid="{shape_id}"/></p:tgtEl>'
            f'</p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>')


def _silence_on_entry(shape_ids: list[int], ids) -> str:
    """Stop every medium as the slide appears. PowerPoint plays nothing by itself anyway, so there this does
    nothing; LibreOffice starts every embedded medium on its own, and this is what keeps it silent until the
    person clicks (measured with LibreOffice 24.2: no audio stream before the click)."""
    sequence, group, inner = next(ids), next(ids), next(ids)
    calls = "".join(_command("stop", 3, "afterEffect" if i == 0 else "withEffect", spid, ids)
                    for i, spid in enumerate(shape_ids))
    return (f'<p:seq concurrent="1" nextAc="seek"><p:cTn id="{sequence}" dur="indefinite" nodeType="mainSeq">'
            f'<p:childTnLst><p:par><p:cTn id="{group}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>'
            f'<p:cond evt="onBegin" delay="0"><p:tn val="{sequence}"/></p:cond></p:stCondLst><p:childTnLst>'
            f'<p:par><p:cTn id="{inner}" fill="hold">{_START}<p:childTnLst>{calls}</p:childTnLst></p:cTn></p:par>'
            f'</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn>'
            f'<p:prevCondLst><p:cond evt="onPrev" delay="0">{_SLIDE}</p:cond></p:prevCondLst>'
            f'<p:nextCondLst><p:cond evt="onNext" delay="0">{_SLIDE}</p:cond></p:nextCondLst></p:seq>')


def _toggle_on_click(shape_id: int, ids) -> str:
    """A click on the medium starts it, the next one pauses it (an "interactive sequence")."""
    click = f'<p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="{shape_id}"/></p:tgtEl></p:cond>'
    sequence, outer, inner = next(ids), next(ids), next(ids)
    call = _command("togglePause", 2, "clickEffect", shape_id, ids)
    return (f'<p:seq concurrent="1" nextAc="seek"><p:cTn id="{sequence}" restart="whenNotActive" fill="hold" '
            f'evtFilter="cancelBubble" nodeType="interactiveSeq"><p:stCondLst>{click}</p:stCondLst>'
            f'<p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync><p:childTnLst>'
            f'<p:par><p:cTn id="{outer}" fill="hold">{_START}<p:childTnLst>'
            f'<p:par><p:cTn id="{inner}" fill="hold">{_START}<p:childTnLst>{call}</p:childTnLst></p:cTn></p:par>'
            f'</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn><p:nextCondLst>{click}</p:nextCondLst></p:seq>')


def apply_timing(slide, media: list[tuple[int, str]]) -> None:
    """``media``: (shape id, "video"|"audio"). Replaces what python-pptx wrote."""
    root = slide._element
    for old in root.findall(qn("p:timing")):
        root.remove(old)
    if not media:
        return
    ids = count(2)
    body = (_silence_on_entry([spid for spid, _ in media], ids)
            + "".join(_player(kind, spid, ids) for spid, kind in media)
            + "".join(_toggle_on_click(spid, ids) for spid, _ in media))
    timing = parse_xml(
        f'<p:timing {nsdecls("p", "a", "r")}><p:tnLst><p:par>'
        f'<p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>{body}</p:childTnLst>'
        f'</p:cTn></p:par></p:tnLst></p:timing>')
    extensions = root.find(qn("p:extLst"))
    if extensions is None:
        root.append(timing)
    else:
        extensions.addprevious(timing)
