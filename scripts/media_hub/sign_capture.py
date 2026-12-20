"""Record personal MediaPipe Hands training sequences (20 x 30 frames per sign)."""
from __future__ import annotations

import argparse
import time
from pathlib import Path

import cv2
import numpy as np

from .sign_model import DEFAULT_SIGN_LABELS, SEQ_LEN, pack_two_hands

try:
    import mediapipe as mp  # type: ignore
except ImportError as exc:  # pragma: no cover - requires optional mediapipe
    raise SystemExit("Install mediapipe first: pip install mediapipe") from exc


def extract_hands(result) -> np.ndarray:
    left = right = None
    if result.multi_hand_landmarks and result.multi_handedness:
        for lms, info in zip(result.multi_hand_landmarks, result.multi_handedness):
            pts = np.array([[p.x, p.y, p.z] for p in lms.landmark], dtype=np.float32)
            label = info.classification[0].label
            if label == "Left":
                left = pts
            else:
                right = pts
    return pack_two_hands(left, right)


def main() -> None:
    parser = argparse.ArgumentParser(description="Capture training clips for MyTurn sign classifier.")
    parser.add_argument("--out", default="build/signs", help="Output folder for .npy sequences")
    parser.add_argument("--labels", nargs="*", default=DEFAULT_SIGN_LABELS)
    parser.add_argument("--reps", type=int, default=20, help="Clips per sign")
    parser.add_argument("--camera", type=int, default=0)
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    cap = cv2.VideoCapture(args.camera)
    if not cap.isOpened():
        raise SystemExit(f"Could not open camera index {args.camera}")

    hands = mp.solutions.hands.Hands(
        max_num_hands=2,
        min_detection_confidence=0.6,
        min_tracking_confidence=0.5,
    )
    print("Controls: SPACE = record clip | N = next sign | Q = quit")

    try:
        for label in args.labels:
            label_dir = out_dir / label
            label_dir.mkdir(parents=True, exist_ok=True)
            existing = len(list(label_dir.glob("*.npy")))
            while existing < args.reps:
                ok, frame = cap.read()
                if not ok:
                    continue
                frame = cv2.flip(frame, 1)
                cv2.putText(
                    frame,
                    f"Sign: {label} ({existing}/{args.reps}) | SPACE=rec N=skip Q=quit",
                    (20, 40),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.7,
                    (120, 240, 190),
                    2,
                )
                cv2.imshow("MyTurn Sign Capture", frame)
                key = cv2.waitKey(1) & 0xFF
                if key == ord("q"):
                    return
                if key == ord("n"):
                    break
                if key == ord(" "):
                    for count in (2, 1):
                        ok, cd = cap.read()
                        if ok:
                            cd = cv2.flip(cd, 1)
                            cv2.putText(cd, f"Starting in {count}...", (20, 80), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 220, 255), 3)
                            cv2.imshow("MyTurn Sign Capture", cd)
                            cv2.waitKey(400)
                    seq = []
                    t0 = time.monotonic()
                    while len(seq) < SEQ_LEN:
                        ok, f = cap.read()
                        if not ok:
                            continue
                        f = cv2.flip(f, 1)
                        res = hands.process(cv2.cvtColor(f, cv2.COLOR_BGR2RGB))
                        seq.append(extract_hands(res))
                        cv2.putText(
                            f,
                            f"RECORDING {label} [{len(seq)}/{SEQ_LEN}]",
                            (20, 40),
                            cv2.FONT_HERSHEY_SIMPLEX,
                            0.8,
                            (60, 80, 255),
                            2,
                        )
                        cv2.imshow("MyTurn Sign Capture", f)
                        cv2.waitKey(1)
                    np.save(label_dir / f"{existing:03d}.npy", np.stack(seq, axis=0))
                    print(f"Saved {label}/{existing:03d}.npy in {time.monotonic() - t0:.2f}s")
                    existing += 1
    finally:
        hands.close()
        cap.release()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
