import unittest
from unittest.mock import patch, Mock
from composition_guidance import analyze_composition
from feature_utils import extract_composition_features


def feature(x=.25, y=.15, width=.5, height=.7):
    return dict(personBox=dict(x=x,y=y,width=width,height=height), confidence=.9,personCount=1)


class CompositionTests(unittest.TestCase):
    def test_identical_boxes_ready_without_pose(self):
        r=analyze_composition(feature(),feature())
        self.assertTrue(r['ready']['captureReady'])
        self.assertEqual(r['subjectGuidance'],[])
        self.assertIsNone(r['alignmentError']['poseError'])

    def test_position_and_distance(self):
        r=analyze_composition(feature(),feature(x=.4))
        self.assertIn('右',r['photographerGuidance'][0]['message'])
        self.assertEqual(len(r['selectedGuidance']),1)
        r=analyze_composition(feature(),feature(x=.4,y=.35,width=.2,height=.3))
        scale=next(c for c in r['guidanceCandidates'] if c['category']=='composition_scale')
        self.assertEqual(scale['direction'],'closer')
        self.assertFalse(scale['isResolved'])

    def test_margins_and_no_duplicate_instructions(self):
        r=analyze_composition(feature(),feature(y=.25))
        margins={c['target']:c for c in r['guidanceCandidates'] if c['category']=='composition_margin'}
        self.assertEqual(set(margins),{'top','left','right'})
        self.assertEqual(margins['top']['direction'],'decrease')
        self.assertFalse(margins['top']['isResolved'])
        self.assertEqual(len(r['selectedGuidance']),1)

    def test_unknown_is_not_ready(self):
        for change in [dict(personCount=0),dict(personCount=2),dict(confidence=0),dict(source='fallback-template')]:
            invalid={**feature(),**change}
            for ref,obs in [(invalid,feature()),(feature(),invalid)]:
                r=analyze_composition(ref,obs)
                self.assertFalse(r['ready']['captureReady'])
                self.assertEqual(r['selectedGuidance'][0]['status'],'unknown')

    def test_single_detection_has_box_without_pose_or_mask(self):
        boxes = Mock(conf=[.9])
        model = Mock()
        model.predict.return_value = [Mock(boxes=boxes)]
        with patch('person_detector.load_model', return_value=model) as loader, \
             patch('person_detector._person_indices', return_value=[0]), \
             patch('person_detector._box_tuple', return_value=(25,15,75,85)), \
             patch('feature_utils.detect_person_mask', side_effect=AssertionError('mask must not run')), \
             patch('feature_utils.detect_person_pose_with_count', side_effect=AssertionError('pose must not run')):
            result = extract_composition_features(Mock(width=100,height=100))
        loader.assert_called_once_with(task='detect')
        self.assertEqual(result['personBox'], feature()['personBox'])
        self.assertEqual(result['keypoints'], [])
        self.assertEqual(result['personCount'], 1)
        self.assertEqual(result['confidence'], .9)

    def test_detection_failure_does_not_fabricate_person(self):
        with patch('person_detector.load_model',side_effect=RuntimeError('unavailable')) as model:
            result=extract_composition_features(Mock())
            model.assert_called_once_with(task='detect')
        self.assertEqual(result['personCount'],0)
        self.assertEqual(result['keypoints'],[])
        self.assertEqual(result['confidence'],0)

if __name__=='__main__': unittest.main()
