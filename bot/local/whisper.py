import argparse
import os
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description="Локальная расшифровка через faster-whisper")
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--download", type=Path, metavar="DIR")
    modes.add_argument("--audio", type=Path, metavar="FILE")
    parser.add_argument("--model", type=Path, metavar="DIR")
    args = parser.parse_args()

    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    if args.download:
        from faster_whisper.utils import download_model

        download_model("small", output_dir=str(args.download.resolve()))
        return

    os.environ["HF_HUB_OFFLINE"] = "1"
    if not args.audio.is_file() or not args.model or any(
        not (args.model / name).is_file()
        for name in ("model.bin", "config.json", "tokenizer.json")
    ):
        parser.error("Нужны локальный аудиофайл и скачанная папка модели Whisper.")
    from faster_whisper import WhisperModel

    model = WhisperModel(
        str(args.model.resolve()), device="cpu", compute_type="int8", local_files_only=True
    )
    segments, _ = model.transcribe(
        str(args.audio.resolve()), language="ru", task="transcribe", vad_filter=True
    )
    print(" ".join(segment.text.strip() for segment in segments))


if __name__ == "__main__":
    main()
