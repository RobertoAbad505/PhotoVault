"""In-memory image previews for duplicate review."""

from io import BytesIO
from pathlib import Path
from typing import Tuple


class PreviewUnavailable(Exception):
    """Raised when an image format cannot be rendered for the browser."""


def render_preview(path: str, max_size: Tuple[int, int] = (1200, 900)) -> bytes:
    """Render a bounded JPEG preview without writing a thumbnail to disk.

    Standard image formats are handled by Pillow. RAW decoding is optional and
    uses rawpy when installed; duplicate scanning itself never depends on it.
    """
    try:
        from PIL import Image, ImageOps
    except ImportError as error:
        raise PreviewUnavailable("Install Pillow to enable image previews") from error

    source = Path(path)
    image = None
    try:
        with Image.open(source) as opened:
            opened.load()
            image = ImageOps.exif_transpose(opened).copy()
    except Exception as pillow_error:
        try:
            import rawpy
        except ImportError as error:
            raise PreviewUnavailable(
                "This file needs optional RAW preview support (rawpy)"
            ) from error

        try:
            with rawpy.imread(str(source)) as raw:
                rgb = raw.postprocess(
                    output_bps=8,
                    use_camera_wb=True,
                    half_size=True,
                    no_auto_bright=False,
                )
            image = Image.fromarray(rgb)
        except Exception as raw_error:
            raise PreviewUnavailable(
                "No browser preview is available for this image format"
            ) from raw_error

    try:
        image.thumbnail(max_size, Image.Resampling.LANCZOS)
        if image.mode not in ("RGB", "L"):
            image = image.convert("RGB")
        output = BytesIO()
        image.save(output, format="JPEG", quality=86, optimize=True)
        return output.getvalue()
    finally:
        image.close()
