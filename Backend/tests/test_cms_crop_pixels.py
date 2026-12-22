from io import BytesIO

from PIL import Image, ImageChops, ImageDraw, ImageStat

from tests.test_cms_api import CMS, current_content, seed_cms
from app.modules.cms.image_processing import process_image
from app.modules.cms.media_profiles import PROFILES


def test_focal_and_manual_crops_change_pixels_and_keep_history(client, admin):
    seed_cms()
    _, headers = admin
    original = Image.new('RGB', (1800, 600))
    draw = ImageDraw.Draw(original)
    for x, color in [(0, (230, 30, 20)), (600, (20, 220, 20)), (1200, (20, 30, 230))]:
        draw.rectangle((x, 0, x + 599, 599), fill=color)
    data = BytesIO(); original.save(data, format='PNG')
    uploaded = client.post(f'{CMS}/media', headers=headers,
        data={'category': 'home.services', 'profile': 'services'},
        files={'file': ('asymmetric.png', data.getvalue(), 'image/png')}).json()['data']
    source = uploaded['media']['id']
    before = current_content(client)

    def generate(**settings):
        response = client.post(f'{CMS}/media/{source}/variants/regenerate', headers=headers,
            json={'profile': 'services', 'mobileSourceMediaId': None, 'mobileCrop': None, **settings})
        assert response.status_code == 200, response.text
        result = response.json()['data']
        variant = next(v for v in result['variants'] if v['type'] == 'desktop')
        preview = client.get(f"{CMS}/media/{source}/variants/{variant['id']}/preview")
        assert preview.status_code == 200
        return result, variant, Image.open(BytesIO(preview.content)).convert('RGB')

    left_result, left, left_pixels = generate(focalX=0.05, focalY=0.5, crop=None)
    _, right, right_pixels = generate(focalX=0.95, focalY=0.5, crop=None)
    assert left['id'] != right['id'] and left['src'] != right['src']
    assert left_pixels.getpixel((450, 300))[0] > 200
    assert right_pixels.getpixel((450, 300))[2] > 200
    assert sum(ImageStat.Stat(ImageChops.difference(left_pixels, right_pixels)).mean) / 3 > 60
    duplicate, repeated, repeated_pixels = generate(focalX=0.05, focalY=0.5, crop=None)
    assert duplicate['deduplicated'] and repeated['id'] == left['id']
    assert repeated_pixels.tobytes() == left_pixels.tobytes()
    manual = {'x': 0, 'y': 0, 'width': 0.5, 'height': 1}
    _, manual_left, manual_pixels = generate(focalX=0.95, focalY=0.5, crop=manual,
                                           mobileFocalX=0.95, mobileFocalY=0.5)
    assert manual_pixels.size == (900, 600)
    assert max(ImageStat.Stat(ImageChops.difference(manual_pixels, original.crop((0, 0, 900, 600)))).mean) < 3
    _, _, different_focal = generate(focalX=0.05, focalY=0.5, crop=manual)
    assert different_focal.tobytes() == manual_pixels.tobytes()
    _, _, zoomed = generate(focalX=0.95, crop={'x': 0, 'y': 0.25, 'width': 0.25, 'height': 0.5})
    assert zoomed.size == (450, 300)  # Source pixels are never upscaled.
    assert zoomed.getpixel((225, 150))[0] > 200
    # Explicit mobile automatic mode does not inherit the desktop manual frame.
    generated, _, _ = generate(focalX=0.05, crop=manual, mobileFocalX=0.95, mobileFocalY=0.5)
    mobile = next(v for v in generated['variants'] if v['type'] == 'mobile')
    mobile_pixels = Image.open(BytesIO(client.get(f"{CMS}/media/{source}/variants/{mobile['id']}/preview").content)).convert('RGB')
    assert mobile_pixels.getpixel((mobile_pixels.width // 2, mobile_pixels.height // 2))[2] > 200
    assert client.get(f'{CMS}/media/{source}/preview').content == data.getvalue()
    assert client.get(f"{CMS}/media/{source}/variants/{left_result['variants'][0]['id']}/preview").status_code == 200
    assert client.get(f"{CMS}/media/{source}/variants/{manual_left['id']}/preview").status_code == 200
    assert current_content(client) == before


def test_focal_point_legitimately_leaves_matching_ratio_or_uncropped_pixels_unchanged(tmp_path):
    path = tmp_path / 'matching.png'
    image = Image.new('RGB', (1800, 1200), 'red')
    ImageDraw.Draw(image).rectangle((900, 0, 1799, 1199), fill='blue')
    image.save(path)
    for profile in [PROFILES['services'], PROFILES['about']]:
        _, first, _ = process_image(path, profile, focal_x=0.05)
        _, last, _ = process_image(path, profile, focal_x=0.95)
        left = next(v for v in first if v.variant_type == 'desktop')
        right = next(v for v in last if v.variant_type == 'desktop')
        assert Image.open(BytesIO(left.data)).tobytes() == Image.open(BytesIO(right.data)).tobytes()
