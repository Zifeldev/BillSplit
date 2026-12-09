"""Run inside the OCR image: docker compose run --rm -v "$PWD/services/ocr:/app" ocr python -m unittest test_app"""
import io
import unittest

from PIL import Image

from app import load_upright

ORIENTATION_TAG = 0x0112
ROTATE_90_CW = 6  # "upper-right": what Samsung/iPhone write for portrait shots


def jpeg(width, height, orientation=None):
    img = Image.new("RGB", (width, height), "white")
    exif = Image.Exif()
    if orientation:
        exif[ORIENTATION_TAG] = orientation
    buf = io.BytesIO()
    img.save(buf, "JPEG", exif=exif.tobytes())
    return buf.getvalue()


class LoadUprightTest(unittest.TestCase):
    def test_rotates_photo_with_exif_orientation(self):
        img = load_upright(jpeg(400, 300, ROTATE_90_CW))
        self.assertEqual(img.size, (300, 400))

    def test_keeps_photo_without_exif_orientation(self):
        img = load_upright(jpeg(400, 300))
        self.assertEqual(img.size, (400, 300))

    def test_returns_rgb(self):
        self.assertEqual(load_upright(jpeg(10, 10)).mode, "RGB")

    def test_rejects_non_image(self):
        with self.assertRaises(Exception):
            load_upright(b"not an image")


if __name__ == "__main__":
    unittest.main()
