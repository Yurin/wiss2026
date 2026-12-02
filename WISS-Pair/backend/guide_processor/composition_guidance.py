"""Composition-only guidance. No pose or silhouette inference is required."""
import math
from progressive_guidance import candidate

CONFIG = {"version": "composition-v1", "minConfidence": 0.3,
          "thresholds": {"center": 0.06, "scale": 0.10, "margin": 0.06},
          "categoryWeights": {"composition_position": 3.0, "composition_scale": 2.5, "composition_margin": 2.0}}


def analyze_composition(reference, observation):
    def valid(f, is_reference=False):
        b = f.get("personBox") or {}
        return (f.get("source") != "fallback-template" and (f.get("personCount", 1) == 1 or (is_reference and f.get("referencePersonSelected") is True))
                and f.get("confidence", 0) >= CONFIG["minConfidence"]
                and all(isinstance(b.get(k), (int, float)) and math.isfinite(b[k]) for k in ("x", "y", "width", "height"))
                and b["width"] > 0 and b["height"] > 0)
    known = valid(reference, True) and valid(observation)
    candidates = []
    errors = {"centerError": None, "scaleError": None, "marginError": None, "poseError": None, "totalError": None}
    if known:
        r, o = reference["personBox"], observation["personBox"]
        dx = o["x"] + o["width"]/2 - r["x"] - r["width"]/2
        dy = o["y"] + o["height"]/2 - r["y"] - r["height"]/2
        direction = ("右" if dx > 0 else "左") if abs(dx) >= abs(dy) else ("下" if dy > 0 else "上")
        center = math.hypot(dx, dy)
        size = math.sqrt(o["width"]*o["height"]) - math.sqrt(r["width"]*r["height"])
        candidates.append(candidate("photographer", "composition_position", "person", direction, center, .06, f"カメラを少し{direction}に向けて、人物の位置をお手本に合わせてください", CONFIG))
        candidates.append(candidate("photographer", "composition_scale", "person", "farther" if size > 0 else "closer", abs(size), .10, "少し離れて人物を小さく写してください" if size > 0 else "少し近づいて人物を大きく写してください", CONFIG))
        def margins(b):
            return {"top": b["y"], "left": b["x"], "right": 1-b["x"]-b["width"]}
        rm, om = margins(r), margins(o)
        names = {"top": "頭上", "left": "左側", "right": "右側"}
        for edge in rm:
            delta = om[edge]-rm[edge]
            change = "減らして" if delta > 0 else "増やして"
            candidates.append(candidate("photographer", "composition_margin", edge, "decrease" if delta > 0 else "increase", abs(delta), .06, f"{names[edge]}の余白を少し{change}、お手本に合わせてください", CONFIG))
        errors.update(centerError=center, scaleError=abs(size), marginError=max(abs(om[k]-rm[k]) for k in rm))
        errors["totalError"] = (center/.06 + abs(size)/.10 + errors["marginError"]/.06)/3
    else:
        message = "お手本で人物を1人検出できません。人物がはっきり写ったお手本を選んでください" if not valid(reference, True) else "人物を1人、はっきり画面に収めて再撮影してください"
        candidates.append(candidate("photographer", "composition_position", "person", None, None, .06, message, CONFIG))
    candidates.sort(key=lambda c: (-(c["priorityScore"] or 0), c["candidateId"]))
    selected = [c for c in candidates if not c["isResolved"]][:1]
    ready = known and not selected
    return {"schemaVersion": "2.0", "guidanceProtocolVersion": "composition-v1", "conditionId": "C",
            "guidanceConfig": CONFIG, "readyThresholds": CONFIG["thresholds"],
            "guidanceCandidates": candidates, "selectedGuidance": selected,
            "photographerGuidance": selected, "subjectGuidance": [], "alignmentError": errors,
            "ready": {"framingReady": ready, "captureReady": ready, "guideReady": valid(reference, True)}}
