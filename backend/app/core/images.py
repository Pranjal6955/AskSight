"""Image decoding and validation (A2).

Validation runs on the *decoded* bytes: the declared content type and the
filename are both attacker-controlled, so neither is trusted. A file named
`photo.png` that contains JPEG bytes is accepted as the JPEG it actually is;
a file that is not an image at all is rejected.
"""

from io import BytesIO

from PIL import Image, ImageFilter, ImageOps, ImageStat, UnidentifiedImageError

MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB
# Caps decode memory: Pillow decodes to ~3 bytes per pixel, so a 10 MB file
# can still ask for gigabytes of RAM.
MAX_IMAGE_PIXELS = 40_000_000

# Decoded format -> MIME type. Only these two are accepted.
ALLOWED_FORMATS = {"JPEG": "image/jpeg", "PNG": "image/png"}


def decode_image(data: bytes) -> tuple[Image.Image, str, int, int]:
    """Decode image bytes and return (image, mime_type, width, height).

    Raises ValueError when the bytes are empty, too large, not an image, an
    image in a format we do not accept, or too many pixels to decode safely.
    """
    if not data:
        raise ValueError("The image was empty. Please retake the photo and try again.")
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("The image is too large. Please upload an image of 10 MB or less.")

    try:
        image = Image.open(BytesIO(data))
    except Image.DecompressionBombError as exc:
        raise ValueError("The image is too large. Please use a photo under 40 megapixels.") from exc
    except (UnidentifiedImageError, OSError) as exc:
        raise ValueError(
            "Could not read the image. Please retake the photo and try again."
        ) from exc

    # Checked before load(): decoding allocates ~3 bytes per pixel.
    if image.width * image.height > MAX_IMAGE_PIXELS:
        raise ValueError("The image is too large. Please use a photo under 40 megapixels.")

    try:
        image.load()  # force decode now, so a truncated file fails here
    except (OSError, Image.DecompressionBombError) as exc:
        raise ValueError(
            "Could not read the image. Please retake the photo and try again."
        ) from exc

    fmt = (image.format or "").upper()
    if fmt not in ALLOWED_FORMATS:
        raise ValueError("Only JPEG and PNG images are supported.")

    # Phone cameras commonly store sensor pixels with an EXIF rotation tag.
    # Apply it before inference so dimensions and model input reflect how the
    # user actually framed the photo.
    image = ImageOps.exif_transpose(image)
    width, height = image.size
    return image, ALLOWED_FORMATS[fmt], width, height


def extension_for(mime_type: str) -> str:
    """File extension for a stored MIME type."""
    return {"image/jpeg": ".jpg", "image/png": ".png"}[mime_type]


DARK_GUIDANCE = "The photo is too dark to read. Move to better light and take another photo."
BLURRY_GUIDANCE = "The photo is too blurry to read. Hold the phone steady and take another photo."

# Conservative: only reject a frame with no bright region and almost no sharp
# region. The model repeats this check with finer thresholds before inference.
_LAPLACIAN = ImageFilter.Kernel((3, 3), (0, 1, 0, 1, -4, 1, 0, 1, 0), scale=1, offset=128)


def quality_guidance(image: Image.Image) -> str | None:
    """Actionable camera guidance, or None when the photo is worth asking about."""
    gray = image.convert("L")

    histogram = gray.histogram()
    cutoff = gray.width * gray.height * 0.9
    seen = 0
    bright_tail = 255
    for value, count in enumerate(histogram):
        seen += count
        if seen >= cutoff:
            bright_tail = value
            break
    if bright_tail < 25:
        return DARK_GUIDANCE

    if gray.width <= 4 or gray.height <= 4 or ImageStat.Stat(gray).stddev[0] < 8.0:
        # A flat or gently lit frame is not proof of blur; let the model judge.
        return None
    edges = gray.filter(_LAPLACIAN).crop((2, 2, gray.width - 2, gray.height - 2))
    if ImageStat.Stat(edges).var[0] < 20:
        return BLURRY_GUIDANCE
    return None
