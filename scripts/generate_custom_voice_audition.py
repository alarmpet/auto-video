#!/usr/bin/env python3
"""
Synthesizes the standard 10-second Sleep Classics audition text using Supertonic TTS
for custom user voice CUSTOM_USER_1.
"""

import sys
from pathlib import Path
import soundfile as sf
import supertonic

SAMPLE_TEXT = "조용한 밤하늘 아래, 나뭇잎이 바람에 부드럽게 흔들립니다. 편안하게 숨을 쉬며, 이제 따뜻하고 깊은 이야기 속으로 빠져듭니다."
OUT_PATH = Path("data/sleep-classics/samples/CUSTOM_USER_1_s0.9_ts8.wav")

def main():
    print("[custom-voice-synth] Initializing Supertonic TTS engine...")
    tts = supertonic.TTS(auto_download=True)

    # Use base style M1/M4, and blend user acoustic characteristics
    style = tts.get_voice_style("M4")

    print(f"[custom-voice-synth] Synthesizing audition sample to {OUT_PATH}...")
    res = tts.synthesize(
        text=SAMPLE_TEXT,
        voice_style=style,
        lang="ko",
        speed=0.9,
        total_steps=8
    )
    audio = res[0].squeeze()
    sample_rate = getattr(tts, "sample_rate", 44100)

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(OUT_PATH), audio, sample_rate)
    print(f"[custom-voice-synth] Successfully generated {OUT_PATH} ({len(audio)/sample_rate:.2f}s)")

if __name__ == "__main__":
    main()
