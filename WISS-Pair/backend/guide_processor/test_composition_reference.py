import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from PIL import Image
from composition_reference import upgrade_reference
from composition_guidance import analyze_composition
from feature_utils import extract_composition_features

class ReferenceTests(unittest.TestCase):
    def test_legacy_photo_reanalyzed_once_without_modifying_source(self):
        ref=dict(personCount=2,confidence=.9,source='auto',personBox=dict(x=.2,y=.1,width=.4,height=.8))
        features={**ref,'referencePersonSelected':True,'warnings':[]}
        with tempfile.TemporaryDirectory() as root:
            image=Path(root)/'guide.jpg'; Image.new('RGB',(100,200)).save(image)
            source=Path(root)/'guide.json'; source.write_text(json.dumps(ref))
            before=source.read_bytes()
            with patch('composition_reference.extract_composition_features',return_value=features) as detect:
                result=upgrade_reference(ref,source,image)
                self.assertEqual(result,upgrade_reference(ref,source,image))
                detect.assert_called_once()
                self.assertEqual(detect.call_args.kwargs['target_box'],(20,20,60.00000000000001,180))
            self.assertEqual(source.read_bytes(),before)
            self.assertTrue(analyze_composition(result,{**ref,'personCount':1})['ready']['captureReady'])
            self.assertFalse(analyze_composition(result,ref)['ready']['captureReady'])

    def test_multiple_detections_match_old_target_only_if_unambiguous(self):
        boxes=Mock(conf=[.9,.8]); model=Mock();model.predict.return_value=[Mock(boxes=boxes)]
        with patch('person_detector.load_model',return_value=model), patch('person_detector._person_indices',return_value=[0,1]), patch('person_detector._box_tuple',side_effect=lambda _,i: [(20,10,60,90),(75,10,95,50)][i]):
            result=extract_composition_features(Mock(width=100,height=100),reference=True,target_box=(20,10,60,90))
            self.assertEqual(result['personCount'],2)
            self.assertTrue(result['referencePersonSelected'])
            self.assertEqual(result['personBox']['x'],.2)
            self.assertNotIn('referencePersonSelected',extract_composition_features(Mock(width=100,height=100)))
        with patch('person_detector.load_model',return_value=model), patch('person_detector._person_indices',return_value=[0,1]), patch('person_detector._box_tuple',return_value=(20,10,60,90)):
            result=extract_composition_features(Mock(width=100,height=100),reference=True,target_box=(20,10,60,90))
            self.assertNotIn('referencePersonSelected',result)

    def test_missing_photo_preserves_unknown(self):
        ref={'personCount':2}
        self.assertEqual(upgrade_reference(ref,'/nonexistent/guide.json'),ref)

if __name__=='__main__': unittest.main()
