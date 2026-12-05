"""Video, memory-only: Docling's VideoPipeline without its one disk write.

CONFIDENTIAL. Patent application in preparation.

Docling's ``VideoPipeline._process_video`` (2.127.0) does three things:
transcribe the audio track, sample representative frames, and interleave the
two by timestamp into one DoclingDocument. Frame sampling is already
memory-only — every frame comes back from ffmpeg over a pipe
(``image2pipe``) into a PIL image. Transcription is not: it first writes the
ENTIRE decoded audio track to ``NamedTemporaryFile(suffix=".wav",
delete=False)`` and transcribes that file. ADR-004 refused video for exactly
this, because killing the child on a timeout skips the ``finally`` that
unlinks it.

The WAV exists only to hand Whisper a path. Whisper does not need one: given
a path it runs ``ffmpeg -i <path> -f s16le -ac 1 -ar 16000 -`` and reads the
samples from the PIPE. Handing it the video itself skips the intermediate
file, and the samples are the same — the WAV step converts to 16 kHz mono
s16le, and Whisper's own decode of that WAV is then an identity conversion.
``test_sidecar.py::test_video_audio_matches_docling_bit_for_bit`` proves the
two arrays are equal on a real clip; that equality is what makes this a
parity-preserving change rather than an imitation.

So this module replaces ``_process_video`` with a copy that differs in
exactly two places for stock options, both marked KULOKO below, plus a third
(KULOKO (3)) that runs only when the options carry Kuloko's video profile
(``kuloko_video``: motion frames, a frame floor, scaled frames, face moments), and a
fourth (KULOKO (4)), also Kuloko's profile only, that names the current step for
the progress frames and changes nothing in the document, and a fifth
(KULOKO (5)), Kuloko's profile only, that treats a silent audio track like no
audio track: Whisper is not run on it, and a sixth (KULOKO (6), WP-VPERF),
Kuloko's profile only, that prepares the frames on a thread of their own
while Whisper transcribes (``kuloko_video.FramesJob``: one scan, one wave of
frame grabs, each frame read and queued for describing as it arrives),
keeps Whisper's weights in half precision, and lets describing start once
Whisper is done. With stock
options the document is still stock Docling's
(``test_video_document_is_the_stock_pipelines_document``). The two:

  1. The audio is transcribed from the video path (Whisper decodes it over a
     pipe). Whether the video HAS audio is asked of ffprobe first, matching
     the original's "extraction produced no output -> frames only".
  2. A ``BytesIO`` input is refused instead of spooled to a temp file. The
     sidecar always passes a path; a stream here means a refactor broke that,
     and failing loudly beats spilling the video.

Diarization is not supported: it needs the WAV on disk. The extraction
profile never enables it (``extraction_profile`` refuses a profile that does),
and this copy fails the conversion if it is asked anyway.

Installed once, at sidecar start-up, for the whole process: every path into
``VideoPipeline`` — the legacy profile's converter and docling-serve's jobkit
alike — then runs this method. On a Docling without a VideoPipeline (2.99,
where .mp4 is an AUDIO format and AsrPipeline transcribes it in place) there
is nothing to patch and ``install()`` reports False.

The body is Docling's (MIT, © The Docling Contributors), kept line-for-line
so a version bump can be diffed against it. ``SUPPORTED_DOCLING`` pins the
version it was copied from; any other version is refused rather than patched,
because a copy of a different version's method is not parity.
"""

from __future__ import annotations

import logging
import re
import subprocess
from io import BytesIO
from pathlib import Path

_log = logging.getLogger(__name__)

#: The Docling release ``_process_video`` below was copied from.
SUPPORTED_DOCLING = "2.127.0"

_INSTALLED = False


def installed() -> bool:
    """True when VideoPipeline in this process is the memory-only copy."""
    return _INSTALLED


def docling_has_video() -> bool:
    try:
        from docling.pipeline import video_pipeline  # noqa: F401
    except ImportError:
        return False
    return True


def _docling_version() -> str | None:
    import importlib.metadata as md

    for dist in ("docling", "docling-slim"):
        try:
            return md.version(dist)
        except md.PackageNotFoundError:
            continue
    return None


def available() -> bool:
    """Whether `install()` would succeed — WITHOUT importing Docling.

    For the probe, which answers in well under a second precisely because it
    never imports the model stack (see `kuloko_prep_sidecar._op_probe`).
    """
    import importlib.util

    try:
        found = importlib.util.find_spec("docling.pipeline.video_pipeline") is not None
    except (ImportError, ValueError):
        found = False
    return found and _docling_version() == SUPPORTED_DOCLING


def has_audio_stream(video_path: Path) -> bool:
    """Whether the file has an audio stream, via ffprobe. Metadata only."""
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "a",
             "-show_entries", "stream=index", "-of", "csv=p=0", str(video_path)],
            capture_output=True, text=True, timeout=60, check=False,
        )
    except Exception:  # noqa: BLE001 - treated as "no audio": frames only
        return False
    return out.returncode == 0 and bool(out.stdout.strip())


#: KULOKO (5): an audio track whose loudest moment is below this is silence.
#: Stock footage and CCTV exports often carry one. Whisper spends longer than
#: the recording on it and can invent words in it.
SILENT_MAX_DB = -60.0

_MAX_VOLUME = re.compile(r"max_volume:\s*(-?inf|-?\d+(?:\.\d+)?) dB")


def audio_is_silent(video_path: Path) -> bool:
    """Whether the first audio track never rises above SILENT_MAX_DB, by
    ffmpeg's volumedetect over a pipe. Decodes the audio only; writes nothing.
    Any doubt (ffmpeg failed, no reading) is "not silent": it is transcribed."""
    try:
        out = subprocess.run(
            ["ffmpeg", "-nostdin", "-hide_banner", "-i", str(video_path),
             "-map", "0:a:0", "-vn", "-af", "volumedetect", "-f", "null", "-"],
            capture_output=True, text=True, timeout=600, check=False,
        )
    except Exception:  # noqa: BLE001 - doubt means transcribe
        return False
    found = _MAX_VOLUME.search(out.stderr or "")
    if out.returncode != 0 or not found:
        return False
    level = found.group(1)
    return level.endswith("inf") or float(level) <= SILENT_MAX_DB


# Docling's video_pipeline maps .avi→video/x-msvideo (and .mkv→video/x-matroska).
# DocumentOrigin only accepts mimetypes.types_map ∪ _extra_mimetypes; several of
# those video types are missing on RHEL/CentOS Python, so AVI convert fails at
# DocumentOrigin construction with "not a valid MIME type". Same class of bug
# as docling#1848 (audio/x-wav). Register the video set Docling itself emits.
_VIDEO_ORIGIN_MIMES: tuple[str, ...] = (
    "video/mp4",
    "video/avi",
    "video/x-msvideo",
    "video/quicktime",
    "video/x-matroska",
    "video/webm",
)


def _register_video_origin_mimetypes() -> None:
    """Allow Docling's video MIME aliases on DocumentOrigin (in-process)."""
    try:
        from docling_core.types.doc import DocumentOrigin
    except ImportError:
        return
    extras = getattr(DocumentOrigin, "_extra_mimetypes", None)
    if extras is None:
        return
    for mime in _VIDEO_ORIGIN_MIMES:
        if mime not in extras:
            extras.append(mime)


def install() -> bool:
    """Swap VideoPipeline._process_video for the memory-only copy.

    Returns True when installed (or already), False when this Docling has no
    VideoPipeline or is not the version the copy was taken from.
    """
    global _INSTALLED
    _register_video_origin_mimetypes()
    if _INSTALLED:
        return True
    if not docling_has_video():
        return False
    version = _docling_version()
    if version != SUPPORTED_DOCLING:
        _log.warning("VideoPipeline not patched: Docling %s, copy is from %s",
                     version, SUPPORTED_DOCLING)
        return False

    from docling.pipeline import video_pipeline as vp
    from docling.utils import video_frame_sampling as vfs

    import ffmpeg_hwaccel

    # NVDEC / D3D11 on every Docling frame extract (scene sharpness seeks,
    # floor/motion frames). resolve() runs once here so the first video is
    # not the one that pays the lavfi probe.
    ffmpeg_hwaccel.patch_docling(vfs)
    vp.VideoPipeline._process_video = _process_video
    _INSTALLED = True
    return True


def _process_video(self, conv_res) -> None:  # noqa: C901 - Docling's shape, kept
    from docling.datamodel.base_models import ConversionStatus, DoclingComponentType, ErrorItem
    from docling.pipeline import video_pipeline as vp
    from docling_core.types.doc import (ContentLayer, DocItemLabel, DoclingDocument,
                                        DocumentOrigin, ImageRef, TrackSource)
    import shutil

    # 1. Resolve input to a local path
    path_or_stream = conv_res.input._backend.path_or_stream

    if isinstance(path_or_stream, BytesIO):
        # KULOKO (2): never spool a stream to disk. The sidecar passes paths.
        conv_res.errors.append(
            ErrorItem(
                component_type=DoclingComponentType.PIPELINE,
                module_name="VideoPipeline",
                error_message="Kuloko Prep: a video stream would have to be written "
                              "to disk; only a file path is accepted",
            )
        )
        conv_res.status = ConversionStatus.FAILURE
        return
    elif isinstance(path_or_stream, Path):
        video_path = path_or_stream
    else:
        conv_res.errors.append(
            ErrorItem(
                component_type=DoclingComponentType.PIPELINE,
                module_name="VideoPipeline",
                error_message=f"Unsupported input type: {type(path_or_stream)}",
            )
        )
        conv_res.status = ConversionStatus.FAILURE
        return

    # 2. Validate ffmpeg
    if shutil.which("ffmpeg") is None:
        conv_res.errors.append(
            ErrorItem(
                component_type=DoclingComponentType.PIPELINE,
                module_name="VideoPipeline",
                error_message=vp.MISSING_FFMPEG_MESSAGE,
            )
        )
        conv_res.status = ConversionStatus.FAILURE
        return

    if self.pipeline_options.enable_diarization:
        # Diarization needs the WAV on disk; the profile never asks for it.
        conv_res.errors.append(
            ErrorItem(
                component_type=DoclingComponentType.PIPELINE,
                module_name="VideoPipeline",
                error_message="Kuloko Prep: speaker diarization is not supported",
            )
        )
        conv_res.status = ConversionStatus.FAILURE
        return

    # KULOKO (6): Kuloko's profile only (WP-VPERF). The frames are prepared on
    # a thread of their own while Whisper transcribes below, and each is read
    # and described as it arrives (kuloko_video.FramesJob). Joined at 4.
    frames_job = None
    if getattr(self.pipeline_options, "kuloko", None) and self.pipeline_options.generate_frame_images:
        import kuloko_video

        frames_job = kuloko_video.FramesJob(video_path, self.pipeline_options,
                                            self.pipeline_options.kuloko)
        transcribing = kuloko_video.span("transcribing").__enter__()

    # 3. Extract audio and transcribe
    # KULOKO (1): no WAV. Whisper decodes the video's audio itself, over a
    # pipe, to the same samples the WAV would have held.
    transcript_items = []
    has_audio = has_audio_stream(video_path)
    # KULOKO (5): Kuloko's profile only - a silent track is not transcribed.
    if has_audio and getattr(self.pipeline_options, "kuloko", None) \
            and audio_is_silent(video_path):
        vp._log.warning("Audio track of %s is silent; document will contain "
                        "frames only.", video_path.name)
    elif has_audio:
        # Which device Whisper was loaded on (Docling decides: CUDA when this
        # torch can use a GPU), reported in the response - see compute.py.
        import compute
        compute.LAST_ASR_DEVICE = str(getattr(self._asr_model, "device", None)
                                      or getattr(getattr(self._asr_model, "model", None),
                                                 "device", "unknown"))
        # KULOKO (6): Whisper back on its GPU if the last video rested it,
        # its weights in half precision (same arithmetic; kuloko_video).
        if frames_job is not None:
            kuloko_video.whisper_ready(self._asr_model)
        try:
            transcript_items = self._asr_model.transcribe(video_path)
        except RuntimeError as exc:
            # Whisper's "Failed to load audio": the original's extraction
            # producing no output. Frames only, as there.
            vp._log.warning("Audio decode failed for %s; document will contain "
                            "frames only. (%s)", video_path.name, str(exc)[-200:])
            transcript_items = []
        else:
            transcript_items = vp._merge_into_sentences(transcript_items)
    else:
        vp._log.warning(
            "Audio extraction produced no output for %s; "
            "document will contain frames only.",
            video_path.name,
        )
    # KULOKO (6): Whisper is done, so describing may start now: on any GPU,
    # never beside Whisper (two processes on one card take turns slowly). On
    # a small GPU Whisper's weights leave the card first, to make room for
    # the vision model.
    if frames_job is not None:
        transcribing.__exit__(None, None, None)
        kuloko_video.whisper_rest(self._asr_model)
        frames_job.whisper_done()

    # 4. Sample frames
    opts = self.pipeline_options
    # KULOKO (3)+(4): when the Kuloko profile's scene and face probe rates
    # match (the defaults), one hwaccel decode collects scene thumbs, faces
    # and motion together — Docling's grid pass and Kuloko's face pass used
    # to each walk the whole file. Phase names stay in order; the long decode
    # is timed under "scenes", and "scanning" covers motion/floor seeks.
    kuloko = getattr(opts, "kuloko", None)
    frames = []
    scanned: dict | None = None
    if kuloko and frames_job is None:
        import kuloko_video

        kuloko_video.set_phase("scenes")
    if opts.generate_frame_images and frames_job is None:
        combine = (
            kuloko is not None
            and opts.frame_sampling_mode == vp.VideoFrameSamplingMode.SCENE_CHANGE
            and abs(float(opts.scene_change_probe_fps) - float(kuloko["face_probe_fps"]))
            < 1e-9
        )
        if combine:
            import kuloko_video

            scanned = kuloko_video.scan(video_path, kuloko)
            sampler = vp.SimpleSceneChangeFrameSampler(
                prominence=opts.scene_change_prominence,
                cuts_per_minute=opts.cuts_per_minute,
                probe_fps=opts.scene_change_probe_fps,
                min_scene_duration_seconds=opts.min_scene_duration_seconds,
                max_frames=opts.max_sampled_frames,
                smooth_window=opts.scene_change_smooth_window,
            )
            sampler._probe_frames = lambda _path: scanned["thumbs"]
            try:
                frames = sampler.sample(video_path)
            except Exception as exc:
                vp._log.warning("Frame sampling failed: %s", exc)
        else:
            if opts.frame_sampling_mode == vp.VideoFrameSamplingMode.SCENE_CHANGE:
                sampler = vp.SimpleSceneChangeFrameSampler(
                    prominence=opts.scene_change_prominence,
                    cuts_per_minute=opts.cuts_per_minute,
                    probe_fps=opts.scene_change_probe_fps,
                    min_scene_duration_seconds=opts.min_scene_duration_seconds,
                    max_frames=opts.max_sampled_frames,
                    smooth_window=opts.scene_change_smooth_window,
                )
            else:
                sampler = vp.FixedIntervalFrameSampler(
                    interval_seconds=opts.frame_interval_seconds,
                    max_frames=opts.max_sampled_frames,
                )
            try:
                frames = sampler.sample(video_path)
            except Exception as exc:
                vp._log.warning("Frame sampling failed: %s", exc)

    # KULOKO (3): Kuloko's video profile (kuloko_video), only when the options
    # carry it - stock options run exactly the code above and below. A floor
    # under the scene frames, frames scaled to what description reads, and the
    # face moments. A face pass that fails raises: a video whose faces were
    # silently not looked for must not be submitted as if they had been.
    face_moments = []
    motion_times: set[float] = set()
    kuloko_frames = []
    if frames_job is not None:
        # KULOKO (6): (seconds, scene id, JPEG, size), read and described.
        kuloko_frames, face_moments, motion_times = frames_job.join()
    elif kuloko:
        import kuloko_video

        kuloko_video.set_phase("scanning")
        probed = scanned if scanned is not None else kuloko_video.probe(video_path, kuloko)
        if opts.generate_frame_images:
            frames, motion_times = kuloko_video.add_motion_frames(
                video_path, frames, probed["motion"], kuloko)
            frames = kuloko_video.add_floor_frames(video_path, frames, kuloko)
            frames = [f.model_copy(update={"image": kuloko_video.scale_down(
                f.image, kuloko["frame_max_edge"])}) for f in frames]
        face_moments = probed["faces"]

    # 5. Build DoclingDocument
    filename = conv_res.input.file.name or "video.mp4"
    _register_video_origin_mimetypes()
    origin = DocumentOrigin(
        filename=filename,
        mimetype=vp._video_mimetype(filename),
        binary_hash=conv_res.input.document_hash,
    )
    conv_res.document = DoclingDocument(
        name=conv_res.input.file.stem or "video", origin=origin
    )

    # 6. Merge transcript + frames by timestamp
    events = []
    for item in transcript_items:
        if (
            item.start_time is not None
            and item.end_time is not None
            and item.text.strip()
        ):
            events.append((item.start_time, 1, item))
    for frame in frames:
        events.append((frame.timestamp, 0, frame))
    # KULOKO (6): the job's frames, JPEG already.
    for t, scene_id, jpeg, size in kuloko_frames:
        events.append((t, 0, ("frame", t, scene_id, jpeg, size)))
    # KULOKO (3): face moments are pictures too, identified as such.
    for t, crop, _score in face_moments:
        events.append((t, 0, ("face", t, crop)))

    events.sort(key=lambda e: (e[0], e[1]))

    for _, event_type, payload in events:
        if event_type == 0:
            if isinstance(payload, tuple) and payload[0] == "frame":  # KULOKO (6)
                _tag, t, scene_id, jpeg, size = payload
                conv_res.document.add_picture(
                    image=kuloko_video.jpeg_ref(jpeg, size),
                    content_layer=ContentLayer.BODY,
                    source=TrackSource(
                        start_time=t, end_time=t + 0.001,
                        identifier=(f"scene:{scene_id}" if scene_id is not None
                                    else "motion" if t in motion_times else "interval"),
                    ),
                )
                continue
            if isinstance(payload, tuple):  # KULOKO (3): a face moment
                _tag, t, crop = payload
                try:
                    conv_res.document.add_picture(
                        image=ImageRef.from_pil(crop, dpi=72),
                        content_layer=ContentLayer.BODY,
                        source=TrackSource(start_time=t, end_time=t + 0.001,
                                           identifier="face"),
                    )
                except Exception as exc:
                    raise RuntimeError(f"face moment at {t:.3f}s not added") from exc
                continue
            frame = payload
            try:
                conv_res.document.add_picture(
                    image=ImageRef.from_pil(frame.image, dpi=72),
                    content_layer=ContentLayer.BODY,
                    source=TrackSource(
                        start_time=frame.timestamp,
                        end_time=frame.timestamp + 0.001,
                        identifier=(
                            f"scene:{frame.scene_id}"
                            if frame.scene_id is not None
                            # KULOKO (3): motion and floor frames are labelled;
                            # stock: None
                            else (("motion" if frame.timestamp in motion_times
                                   else "interval") if kuloko else None)
                        ),
                    ),
                )
            except Exception as exc:
                vp._log.warning(
                    "Failed to add frame at %.3fs: %s",
                    frame.timestamp,
                    exc,
                )
        else:
            item = payload
            try:
                conv_res.document.add_text(
                    label=DocItemLabel.TEXT,
                    text=item.text,
                    content_layer=ContentLayer.BODY,
                    source=TrackSource(
                        start_time=item.start_time,
                        end_time=item.end_time,
                        voice=item.speaker,
                    ),
                )
            except Exception as exc:
                vp._log.warning(
                    "Failed to add transcript at %.3fs: %s",
                    item.start_time,
                    exc,
                )


_process_video._kuloko_memory_only = True  # type: ignore[attr-defined]
