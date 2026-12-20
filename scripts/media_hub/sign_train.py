"""Train a compact CPU-friendly PyTorch sign/gesture classifier and export ONNX + labels.json."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

from .sign_model import FEATURE_DIM, SEQ_LEN


class TinySignNet(nn.Module):
    """Compact temporal encoder: averages pooled sequence features + GRU summary -> class logits."""

    def __init__(self, num_classes: int, input_dim: int = FEATURE_DIM, hidden: int = 96) -> None:
        super().__init__()
        self.gru = nn.GRU(input_dim, hidden, num_layers=2, batch_first=True, dropout=0.15)
        self.head = nn.Sequential(
            nn.Linear(hidden * 2, 96),
            nn.ReLU(),
            nn.Dropout(0.15),
            nn.Linear(96, num_classes),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out, _ = self.gru(x)
        pooled = torch.cat([out.mean(dim=1), out[:, -1, :]], dim=-1)
        return self.head(pooled)


def load_dataset(data_dir: Path) -> tuple[np.ndarray, np.ndarray, list[str]]:
    labels = sorted([p.name for p in data_dir.iterdir() if p.is_dir() and list(p.glob("*.npy"))])
    xs, ys = [], []
    for idx, label in enumerate(labels):
        for path in sorted((data_dir / label).glob("*.npy")):
            arr = np.load(path).astype(np.float32)
            if arr.shape == (SEQ_LEN, FEATURE_DIM):
                xs.append(arr)
                ys.append(idx)
    if not xs:
        raise ValueError(f"No valid ({SEQ_LEN}, {FEATURE_DIM}) .npy clips found in {data_dir}")
    return np.stack(xs, axis=0), np.array(ys, dtype=np.int64), labels


def train_and_export(data_dir: Path, out_onnx: Path, out_labels: Path, epochs: int = 45) -> float:
    x_np, y_np, labels = load_dataset(data_dir)
    rng = np.random.default_rng(42)
    perm = rng.permutation(len(x_np))
    split = max(1, int(len(x_np) * 0.8))
    train_idx, val_idx = perm[:split], perm[split:] if len(perm) > split else perm[:1]

    x_train = torch.from_numpy(x_np[train_idx])
    y_train = torch.from_numpy(y_np[train_idx])
    x_val = torch.from_numpy(x_np[val_idx])
    y_val = torch.from_numpy(y_np[val_idx])

    model = TinySignNet(num_classes=len(labels))
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-2)
    loss_fn = nn.CrossEntropyLoss()

    for epoch in range(epochs):
        model.train()
        # Mild Gaussian landmark jitter improves robustness across webcams & hands.
        noisy = x_train + torch.randn_like(x_train) * 0.015
        opt.zero_grad()
        loss = loss_fn(model(noisy), y_train)
        loss.backward()
        opt.step()
        if (epoch + 1) % 15 == 0 or epoch == epochs - 1:
            model.eval()
            with torch.no_grad():
                acc = (model(x_val).argmax(dim=1) == y_val).float().mean().item()
            print(f"Epoch {epoch + 1:02d}/{epochs} | loss={loss.item():.3f} | val_acc={acc:.3f}")

    model.eval()
    with torch.no_grad():
        final_acc = (model(x_val).argmax(dim=1) == y_val).float().mean().item()

    out_onnx.parent.mkdir(parents=True, exist_ok=True)
    dummy = torch.zeros(1, SEQ_LEN, FEATURE_DIM, dtype=torch.float32)
    exported_path = out_onnx
    try:
        try:
            torch.onnx.export(
                model,
                dummy,
                str(out_onnx),
                input_names=["input"],
                output_names=["logits"],
                opset_version=17,
                dynamo=False,
            )
        except TypeError:
            torch.onnx.export(
                model,
                dummy,
                str(out_onnx),
                input_names=["input"],
                output_names=["logits"],
                opset_version=17,
            )
    except (ModuleNotFoundError, RuntimeError):
        # Export PyTorch weights when optional onnx/onnxscript packages are absent.
        exported_path = out_onnx.with_suffix(".pt")
        torch.save({"state_dict": model.state_dict(), "labels": labels}, exported_path)
    out_labels.write_text(json.dumps(labels, indent=2), encoding="utf-8")
    print(f"Exported {exported_path} ({len(labels)} labels, val_acc={final_acc:.3f})")
    return final_acc


def main() -> None:
    parser = argparse.ArgumentParser(description="Train compact MyTurn sign classifier.")
    parser.add_argument("--data", default="build/signs")
    parser.add_argument("--out-model", default="build/signs/sign_model.onnx")
    parser.add_argument("--out-labels", default="build/signs/labels.json")
    parser.add_argument("--epochs", type=int, default=45)
    args = parser.parse_args()
    train_and_export(Path(args.data), Path(args.out_model), Path(args.out_labels), epochs=args.epochs)


if __name__ == "__main__":
    main()
