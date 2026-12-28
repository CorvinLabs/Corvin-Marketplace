"""The slide's media timing, as PowerPoint writes it: every medium gets its player node (``p:video`` or
``p:audio``); media marked automatic also start when the slide appears."""
from __future__ import annotations

from itertools import count

from pptx.oxml import parse_xml
from pptx.oxml.ns import nsdecls, qn


def _player(kind: str, shape_id: int, ids) -> str:
    return (f'<p:{kind}><p:cMediaNode vol="80000"><p:cTn id="{next(ids)}" fill="hold" display="0">'
            f'<p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn>'
            f'<p:tgtEl><p:spTgt spid="{shape_id}"/></p:tgtEl></p:cMediaNode></p:{kind}>')


def _autoplay(shape_ids: list[int], ids) -> str:
    sequence, group, inner = next(ids), next(ids), next(ids)
    calls = "".join(
        f'<p:par><p:cTn id="{next(ids)}" presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" '
        f'nodeType="{"afterEffect" if i == 0 else "withEffect"}"><p:stCondLst><p:cond delay="0"/></p:stCondLst>'
        f'<p:childTnLst><p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr><p:cTn id="{next(ids)}" dur="1" fill="hold"/>'
        f'<p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>'
        for i, spid in enumerate(shape_ids))
    slide = "<p:tgtEl><p:sldTgt/></p:tgtEl>"
    return (f'<p:seq concurrent="1" nextAc="seek"><p:cTn id="{sequence}" dur="indefinite" nodeType="mainSeq">'
            f'<p:childTnLst><p:par><p:cTn id="{group}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>'
            f'<p:cond evt="onBegin" delay="0"><p:tn val="{sequence}"/></p:cond></p:stCondLst><p:childTnLst>'
            f'<p:par><p:cTn id="{inner}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>'
            f'{calls}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn>'
            f'<p:prevCondLst><p:cond evt="onPrev" delay="0">{slide}</p:cond></p:prevCondLst>'
            f'<p:nextCondLst><p:cond evt="onNext" delay="0">{slide}</p:cond></p:nextCondLst></p:seq>')


#: The media commands PowerPoint's own "Play / Pause / Stop" triggers use: command and preset id.
COMMANDS = {"play": ("playFrom(0.0)", 1), "pause": ("togglePause", 2), "stop": ("stop", 3)}


def _trigger(button_id: int, action: str, media_id: int, ids) -> str:
    """A click on the button shape runs the command on the medium (an "interactive sequence")."""
    command, preset = COMMANDS[action]
    click = f'<p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="{button_id}"/></p:tgtEl></p:cond>'
    start = '<p:stCondLst><p:cond delay="0"/></p:stCondLst>'
    sequence, outer, inner, effect, behaviour = (next(ids) for _ in range(5))
    return (f'<p:seq concurrent="1" nextAc="seek"><p:cTn id="{sequence}" restart="whenNotActive" fill="hold" '
            f'evtFilter="cancelBubble" nodeType="interactiveSeq"><p:stCondLst>{click}</p:stCondLst>'
            f'<p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync><p:childTnLst>'
            f'<p:par><p:cTn id="{outer}" fill="hold">{start}<p:childTnLst>'
            f'<p:par><p:cTn id="{inner}" fill="hold">{start}<p:childTnLst>'
            f'<p:par><p:cTn id="{effect}" presetID="{preset}" presetClass="mediacall" presetSubtype="0" fill="hold" '
            f'nodeType="clickEffect">{start}<p:childTnLst><p:cmd type="call" cmd="{command}"><p:cBhvr>'
            f'<p:cTn id="{behaviour}" dur="1" fill="hold"/><p:tgtEl><p:spTgt spid="{media_id}"/></p:tgtEl>'
            f'</p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst>'
            f'</p:cTn></p:par></p:childTnLst></p:cTn><p:nextCondLst>{click}</p:nextCondLst></p:seq>')


def apply_timing(slide, media: list[tuple[int, str, bool]], controls: list[tuple[int, str, int]] = ()) -> None:
    """``media``: (shape id, "video"|"audio", start automatically). ``controls``: (button shape id, "play"|
    "pause"|"stop", media shape id). Replaces what python-pptx wrote."""
    root = slide._element
    for old in root.findall(qn("p:timing")):
        root.remove(old)
    if not media:
        return
    ids = count(2)
    automatic = [spid for spid, _, auto in media if auto]
    body = ((_autoplay(automatic, ids) if automatic else "") + "".join(_player(k, s, ids) for s, k, _ in media)
            + "".join(_trigger(button, action, medium, ids) for button, action, medium in controls))
    timing = parse_xml(
        f'<p:timing {nsdecls("p", "a", "r")}><p:tnLst><p:par>'
        f'<p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>{body}</p:childTnLst>'
        f'</p:cTn></p:par></p:tnLst></p:timing>')
    extensions = root.find(qn("p:extLst"))
    if extensions is None:
        root.append(timing)
    else:
        extensions.addprevious(timing)
