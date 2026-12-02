"""Upgrade legacy reference features using the stored, already-cropped photo.
The source features/photo remain untouched; results are cached separately.
"""
import hashlib
import json
from pathlib import Path
from PIL import Image
from feature_utils import extract_composition_features


def upgrade_reference(reference, reference_path, image_path=None):
    if reference.get('compositionVersion') == 2:
        return reference
    image_path = Path(image_path) if image_path else Path(reference_path).with_suffix('.jpg')
    if not image_path.is_file():
        # Do not reinterpret multiple old detections as a valid single person.
        return reference
    fingerprint = hashlib.sha256((json.dumps(reference, sort_keys=True) + str(image_path.resolve()) + str(image_path.stat().st_mtime_ns) + ':composition-v2').encode()).hexdigest()
    cache = image_path.parent / 'composition-cache' / (fingerprint + '.json')
    if cache.is_file():
        return json.loads(cache.read_text())
    with Image.open(image_path) as opened:
        image = opened.convert('RGB')
    b = reference.get('personBox') or {}
    target = None
    if reference.get('source') != 'fallback-template' and reference.get('confidence', 0) >= .3 and b.get('width',0)>0 and b.get('height',0)>0:
        target = (b['x']*image.width, b['y']*image.height,
                  (b['x']+b['width'])*image.width, (b['y']+b['height'])*image.height)
    features = extract_composition_features(image, reference=True, target_box=target)
    updated = {**reference, **features, 'analysisMode':'composition', 'compositionVersion':2}
    # Transient model failures must be retried, not permanently cached.
    if not any('エラー' in warning for warning in features['warnings']):
        cache.parent.mkdir(parents=True, exist_ok=True)
        temporary = cache.with_suffix('.tmp')
        temporary.write_text(json.dumps(updated, ensure_ascii=False))
        temporary.replace(cache)
    return updated
