"""Deterministic beta disfluency cleaner (part-word repeats, whole-word repeats, prolongations).

Designed for preview-and-confirm safety: preserves all numbers, dates, currencies, and acronyms verbatim.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

# Legitimate doubled English words we must never collapse automatically.
_KEEP_DOUBLE_WORDS = frozenset({"had", "that", "very", "really", "bye", "ha", "no", "wait"})
_FILLERS = frozenset({"uh", "um", "uhm", "er", "erm", "ah"})
# Match real part-word stutters like "b-b-budget", "w-we", "sss-server" WITHOUT touching "real-time" or "co-founder".
_PART_WORD_RE = re.compile(r"\b(?:([A-Za-z])\1{0,4}-){1,5}(\1[A-Za-z]+)\b", re.I)
# Match stretched sounds inside words like "ssssserver" or "weeee"
_PROLONG_RE = re.compile(r"([A-Za-z])\1{2,}")
_NUMERIC_RE = re.compile(r"\d")


@dataclass
class DisfluencyResult:
    original: str
    cleaned: str
    changes: list[str]
    removed_count: int


def _collapse_prolongation(word: str) -> tuple[str, bool]:
    if _NUMERIC_RE.search(word):
        return word, False
    # Preserve Roman numerals or all-caps acronyms (e.g., III, AAA)
    if word.isupper() and len(word) <= 4:
        return word, False
    collapsed = _PROLONG_RE.sub(r"\1", word)
    # Handle hyphenated prolongation like "sss-server"
    if collapsed != word:
        return collapsed, True
    return word, False


def clean_disfluencies(text: str, remove_fillers: bool = True) -> DisfluencyResult:
    """Strip obvious stuttering repetitions/prolongations while keeping facts/numbers untouched."""
    if not text.strip():
        return DisfluencyResult(original=text, cleaned="", changes=[], removed_count=0)

    working = text.strip()
    changes: list[str] = []

    # 1. Part-word hyphenated repetitions ("b-b-budget" -> "budget", "sss-server" -> "server")
    def _part_repl(match: re.Match[str]) -> str:
        full = match.group(0)
        tail = match.group(2)
        cleaned_tail, _ = _collapse_prolongation(tail)
        changes.append(f"part-word: {full} -> {cleaned_tail}")
        return cleaned_tail

    working = _PART_WORD_RE.sub(_part_repl, working)

    # 2. Token-level prolongation, optional filler removal, and consecutive word repeats
    tokens = working.split()
    out: list[str] = []
    prev_norm = ""
    for raw in tokens:
        lead = re.match(r"^[^\w$€£₹%]*", raw)
        trail = re.search(r"[^\w%]*$", raw)
        prefix = lead.group(0) if lead else ""
        suffix = trail.group(0) if trail else ""
        core = raw[len(prefix) : len(raw) - len(suffix) if suffix else len(raw)]

        if not core:
            out.append(raw)
            continue

        # Never alter numeric, currency, or percentage tokens.
        if _NUMERIC_RE.search(core):
            out.append(raw)
            prev_norm = core.lower()
            continue

        norm = core.lower()
        if remove_fillers and norm in _FILLERS:
            changes.append(f"filler: {core}")
            continue

        collapsed, was_prolonged = _collapse_prolongation(core)
        if was_prolonged:
            changes.append(f"prolongation: {core} -> {collapsed}")
            core = collapsed
            norm = core.lower()

        if prev_norm and norm == prev_norm and norm not in _KEEP_DOUBLE_WORDS:
            changes.append(f"repeat: {core}")
            continue

        out.append(f"{prefix}{core}{suffix}")
        prev_norm = norm

    cleaned = re.sub(r"\s+", " ", " ".join(out)).strip()
    if cleaned and cleaned[0].islower():
        cleaned = cleaned[0].upper() + cleaned[1:]
    return DisfluencyResult(
        original=text,
        cleaned=cleaned,
        changes=changes,
        removed_count=len(changes),
    )
