import unittest
from PIL import Image, ImageChops
from guide_types import eye_marker, create_keypoints_guide, create_rectangle_guide, GuideDetectionError

class EyeGuideTests(unittest.TestCase):
    def setUp(self):
        self.image = Image.new('RGB', (400, 600))
        self.box = (40, 30, 360, 580)

    def test_both_eyes_keep_existing_marker(self):
        marker = eye_marker(self.image, [(0,0,0),(160,100,.9),(240,100,.9)], self.box)
        self.assertEqual(marker, ((200,100),48))

    def test_one_eye_marks_only_detected_position(self):
        marker = eye_marker(self.image, [(0,0,0),(160,100,.9),(240,100,.1)], self.box)
        self.assertEqual(marker, ((160,100),6))

    def test_hidden_or_invalid_eyes_preserve_rectangle(self):
        expected = create_rectangle_guide(self.image,self.box)
        for points in [None, [], [(0,0,0),(160,100,.1),(240,100,.1)],
                       [(0,0,0),(float('nan'),100,.9),(390,100,.9)]]:
            actual = create_keypoints_guide(self.image,self.box,points)
            self.assertIsNone(ImageChops.difference(actual,expected).getbbox())

    def test_missing_person_still_rejected(self):
        with self.assertRaises(GuideDetectionError):
            create_keypoints_guide(self.image,None,None)

if __name__ == '__main__': unittest.main()
