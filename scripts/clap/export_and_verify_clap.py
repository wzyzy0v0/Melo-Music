#!/usr/bin/env python3
"""
Melo CLAP 官方权重导出与一致性校验脚本
----------------------------------------
1. 从官方 LAION `laion/clap-htsat-unfused` 导出纯音频编码器 + 投影层（L2 归一化 512 维）至 ONNX (opset 17)。
2. 抽取最多 20 首本地音频，逐首比对 transformers 原版与 ONNX Runtime 输出余弦相似度（门禁 > 0.999）。
3. 导出一段确定性正弦测试信号的 Slaney log-mel [1, 1, 1001, 64] 基准供 Rust `clap_engine.rs` 逐元素比对。
4. 自动计算 SHA-256，生成 manifest.json 供上传至 dl.wzy0v0.fun / hf-mirror。

用法:
  python scripts/clap/export_and_verify_clap.py --out-dir ./clap_export --audio-dir "D:/Music"
"""

import argparse
import hashlib
import json
import os
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


class ClapAudioEncoderWrapper(nn.Module):
    def __init__(self, clap_model):
        super().__init__()
        self.audio_model = clap_model.audio_model
        self.audio_projection = clap_model.audio_projection

    def forward(self, input_features: torch.Tensor) -> torch.Tensor:
        # input_features: [B, 1, 1001, 64] float32 log-mel
        out = self.audio_model(input_features=input_features)
        pooled = out.pooler_output
        embeds = self.audio_projection(pooled)
        return F.normalize(embeds, p=2, dim=-1)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def export_onnx(model_id: str, out_path: Path, opset: int = 17):
    from transformers import ClapModel

    print(f"[1/4] Loading official weights: {model_id}")
    clap = ClapModel.from_pretrained(model_id)
    clap.eval()
    wrapper = ClapAudioEncoderWrapper(clap).eval()

    dummy = torch.randn(1, 1, 1001, 64, dtype=torch.float32)
    print(f"[2/4] Exporting audio encoder ONNX (opset {opset}) -> {out_path}")
    with torch.no_grad():
        torch.onnx.export(
            wrapper,
            (dummy,),
            str(out_path),
            input_names=["input_features"],
            output_names=["audio_embeds"],
            dynamic_axes={"input_features": {0: "batch"}, "audio_embeds": {0: "batch"}},
            opset_version=opset,
            do_constant_folding=True,
        )
    print(f"      Exported size: {out_path.stat().st_size / (1024 * 1024):.2f} MB")
    return clap


def verify_cosine(clap, onnx_path: Path, model_id: str, audio_dir: Path | None, limit: int = 20):
    import onnxruntime as ort
    from transformers import ClapFeatureExtractor

    extractor = ClapFeatureExtractor.from_pretrained(model_id)
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])

    audio_files = []
    if audio_dir and audio_dir.is_dir():
        exts = {".mp3", ".flac", ".wav", ".m4a", ".ogg"}
        for p in sorted(audio_dir.rglob("*")):
            if p.is_file() and p.suffix.lower() in exts:
                audio_files.append(p)
                if len(audio_files) >= limit:
                    break

    cosines = []
    if audio_files:
        import librosa

        print(f"[3/4] Verifying ONNX vs PyTorch on {len(audio_files)} real tracks...")
        for p in audio_files:
            wav, _ = librosa.load(str(p), sr=48000, mono=True, duration=10.0)
            feats = extractor(wav, sampling_rate=48000, return_tensors="pt")["input_features"]
            with torch.no_grad():
                pt_emb = F.normalize(clap.get_audio_features(input_features=feats), p=2, dim=-1).numpy()[0]
            ort_emb = sess.run(["audio_embeds"], {"input_features": feats.numpy()})[0][0]
            cos = float(np.dot(pt_emb, ort_emb) / (np.linalg.norm(pt_emb) * np.linalg.norm(ort_emb) + 1e-12))
            cosines.append(cos)
            print(f"      {p.name[:40]:40s} cos={cos:.6f}")
    else:
        print(f"[3/4] No --audio-dir provided, verifying on {limit} synthetic waveforms...")
        rng = np.random.default_rng(42)
        for i in range(limit):
            t = np.linspace(0, 10.0, 480000, endpoint=False, dtype=np.float32)
            freq = 180.0 + i * 37.0
            wav = (0.4 * np.sin(2 * np.pi * freq * t) + 0.1 * rng.standard_normal(len(t))).astype(np.float32)
            feats = extractor(wav, sampling_rate=48000, return_tensors="pt")["input_features"]
            with torch.no_grad():
                pt_emb = F.normalize(clap.get_audio_features(input_features=feats), p=2, dim=-1).numpy()[0]
            ort_emb = sess.run(["audio_embeds"], {"input_features": feats.numpy()})[0][0]
            cos = float(np.dot(pt_emb, ort_emb) / (np.linalg.norm(pt_emb) * np.linalg.norm(ort_emb) + 1e-12))
            cosines.append(cos)

    min_cos = min(cosines)
    mean_cos = float(np.mean(cosines))
    print(f"      Result: min_cos={min_cos:.6f}, mean_cos={mean_cos:.6f} (gate > 0.999)")
    assert min_cos > 0.999, f"Cosine consistency gate failed: min_cos={min_cos}"
    return min_cos, mean_cos, extractor


def dump_mel_reference(extractor, out_dir: Path):
    # Deterministic 440Hz + 880Hz sine reference for Rust Slaney log-mel alignment check
    t = np.linspace(0, 10.0, 480000, endpoint=False, dtype=np.float32)
    wav = (0.5 * np.sin(2 * np.pi * 440.0 * t) + 0.25 * np.sin(2 * np.pi * 880.0 * t)).astype(np.float32)
    mel = extractor(wav, sampling_rate=48000, return_tensors="np")["input_features"]  # [1, 1, 1001, 64]
    ref_path = out_dir / "mel_reference_440_880.npy"
    np.save(ref_path, mel.astype(np.float32))
    print(f"[4/4] Saved Mel reference {mel.shape} -> {ref_path} (min={mel.min():.4f}, max={mel.max():.4f}, mean={mel.mean():.4f})")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-id", default="laion/clap-htsat-unfused")
    parser.add_argument("--out-dir", default="./clap_export")
    parser.add_argument("--audio-dir", default=None)
    parser.add_argument("--opset", type=int, default=17)
    parser.add_argument("--limit", type=int, default=20)
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = out_dir / "clap_audio.onnx"

    clap = export_onnx(args.model_id, onnx_path, opset=args.opset)
    min_cos, mean_cos, extractor = verify_cosine(
        clap, onnx_path, args.model_id, Path(args.audio_dir) if args.audio_dir else None, args.limit
    )
    dump_mel_reference(extractor, out_dir)

    manifest = {
        "version": "1.0.0",
        "modelId": args.model_id,
        "opset": args.opset,
        "onnxFile": onnx_path.name,
        "onnxBytes": onnx_path.stat().st_size,
        "onnxSha256": sha256_file(onnx_path),
        "verifyMinCosine": round(min_cos, 6),
        "verifyMeanCosine": round(mean_cos, 6),
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Done! Manifest written to {manifest_path}")


if __name__ == "__main__":
    main()
