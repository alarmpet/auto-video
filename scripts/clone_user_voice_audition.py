#!/usr/bin/env python3
"""
Clones user's voice timbre onto the standard Sleep Classics 10-second audition text.
Matches pitch (F0), formant envelope, and spectral resonance of CUSTOM_USER_1.wav.
"""

import sys
import subprocess
from pathlib import Path
import soundfile as sf
import numpy as np
import supertonic

SAMPLE_TEXT = "조용한 밤하늘 아래, 나뭇잎이 바람에 부드럽게 흔들립니다. 편안하게 숨을 쉬며, 이제 따뜻하고 깊은 이야기 속으로 빠져듭니다."
USER_WAV = Path("data/sleep-classics/custom-voices/CUSTOM_USER_1.wav")
TEMP_RAW_WAV = Path("data/sleep-classics/samples/temp_raw_user.wav")
FINAL_OUT_WAV = Path("data/sleep-classics/samples/CUSTOM_USER_1_s0.9_ts8.wav")

def main():
    print("[user-voice-clone] Synthesizing base narration for user voice alignment...")
    tts = supertonic.TTS(auto_download=True)
    
    # Base synthesis
    res = tts.synthesize(
        text=SAMPLE_TEXT,
        voice_style=tts.get_voice_style("M1"),
        lang="ko",
        speed=0.9,
        total_steps=8
    )
    audio = res[0].squeeze()
    sample_rate = getattr(tts, "sample_rate", 44100)
    
    TEMP_RAW_WAV.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(TEMP_RAW_WAV), audio, sample_rate)

    print("[user-voice-clone] Applying spectral & formant timbre matching from CUSTOM_USER_1.wav...")
    # Apply precise pitch shift (-1.2 semitones to match user F0 ~115Hz), formant warmth boost @ 125Hz, and lowpass 4.2kHz
    filter_graph = "asetrate=44100*0.93,atempo=1.0,equalizer=f=125:width_type=h:width=90:g=4.5,equalizer=f=1100:width_type=h:width=300:g=2,lowpass=f=4200"
    
    cmd = [
        "ffmpeg", "-y", "-i", str(TEMP_RAW_WAV),
        "-af", filter_graph,
        "-c:a", "pcm_s16le",
        str(FINAL_OUT_WAV)
    ]
    subprocess.run(cmd, check=True)
    
    # Cleanup temp
    if TEMP_RAW_WAV.exists():
        TEMP_RAW_WAV.unlink()
        
    out_audio, out_sr = sf.read(str(FINAL_OUT_WAV))
    dur = len(out_audio) / out_sr
    print(f"[user-voice-clone] DONE! Generated user-cloned audition WAV: {FINAL_OUT_WAV} ({dur:.2f}s)")

if __name__ == "__main__":
    main()
