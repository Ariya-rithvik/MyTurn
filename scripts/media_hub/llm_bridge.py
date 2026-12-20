"""Optional fast LLM expansion & homophene repair with strict number/date preservation."""
from __future__ import annotations

import json
import re
import urllib.request
from typing import Optional

from .config import HubConfig

_NUMBER_RE = re.compile(r"\b(?:\$|€|£|₹)?\d[\d,.:/%-]*[kKmMbB]?\b")
_SAFE_ABBREVS = [
    (re.compile(r"\btmrw\b", re.I), "tomorrow"),
    (re.compile(r"\bwk\b", re.I), "week"),
    (re.compile(r"\bwks\b", re.I), "weeks"),
    (re.compile(r"\bpls\b", re.I), "please"),
    (re.compile(r"\bthx\b", re.I), "thanks"),
    (re.compile(r"\bimo\b", re.I), "in my view"),
    (re.compile(r"\basap\b", re.I), "as soon as possible"),
    (re.compile(r"\bmsg\b", re.I), "message"),
    (re.compile(r"\bmon\b", re.I), "Monday"),
    (re.compile(r"\btue\b", re.I), "Tuesday"),
    (re.compile(r"\bwed\b", re.I), "Wednesday"),
    (re.compile(r"\bthu\b", re.I), "Thursday"),
    (re.compile(r"\bfri\b", re.I), "Friday"),
    (re.compile(r"\boct\b", re.I), "October"),
    (re.compile(r"\bnov\b", re.I), "November"),
    (re.compile(r"\bdec\b", re.I), "December"),
]


def offline_expand(text: str) -> str:
    clean = re.sub(r"\s+", " ", text).strip()
    if not clean:
        return ""
    for pattern, repl in _SAFE_ABBREVS:
        clean = pattern.sub(repl, clean)
    clean = re.sub(r"\s*,\s*", ", ", clean)
    clean = clean[0].upper() + clean[1:]
    if not re.search(r"[.!?]$", clean):
        clean += "."
    return clean


def changed_numbers(original: str, proposed: str) -> list[str]:
    orig = {m.group(0).lower() for m in _NUMBER_RE.finditer(original)}
    prop = {m.group(0).lower() for m in _NUMBER_RE.finditer(proposed)}
    return sorted(orig.symmetric_difference(prop))


class LlmBridge:
    def __init__(self, config: HubConfig) -> None:
        self.config = config

    @property
    def provider_name(self) -> Optional[str]:
        if not self.config.allow_external_llm:
            return None
        if self.config.groq_api_key:
            return f"groq:{self.config.groq_model}"
        if self.config.gemini_api_key:
            return f"gemini:{self.config.gemini_model}"
        return None

    def _call_llm(self, system_prompt: str, user_prompt: str) -> tuple[Optional[str], str]:
        # Never contact external APIs silently just because environment keys exist.
        if not self.config.allow_external_llm:
            return None, "offline-template"
        if self.config.groq_api_key:
            try:
                body = json.dumps(
                    {
                        "model": self.config.groq_model,
                        "temperature": 0.1,
                        "max_tokens": 120,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                    }
                ).encode()
                req = urllib.request.Request(
                    "https://api.groq.com/openai/v1/chat/completions",
                    data=body,
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {self.config.groq_api_key}",
                    },
                )
                with urllib.request.urlopen(req, timeout=5.0) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                return data["choices"][0]["message"]["content"].strip(), f"groq:{self.config.groq_model}"
            except Exception:
                pass

        if self.config.gemini_api_key:
            try:
                url = (
                    f"https://generativelanguage.googleapis.com/v1beta/models/"
                    f"{self.config.gemini_model}:generateContent?key={self.config.gemini_api_key}"
                )
                body = json.dumps(
                    {
                        "systemInstruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"parts": [{"text": user_prompt}]}],
                        "generationConfig": {"temperature": 0.1, "maxOutputTokens": 120},
                    }
                ).encode()
                req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(req, timeout=5.0) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                text = data["candidates"][0]["content"]["parts"][0]["text"].strip()
                return text, f"gemini:{self.config.gemini_model}"
            except Exception:
                pass

        return None, "offline-template"

    def expand_shorthand(self, text: str, glossary: str = "") -> tuple[str, str]:
        system = (
            "Expand shorthand meeting notes into ONE concise, natural spoken sentence in a calm business tone. "
            "Preserve ALL numbers, currencies, percentages, dates, and proper nouns verbatim. "
            "Never invent commitments or new facts. Return ONLY the spoken sentence."
        )
        user = f"Glossary: {glossary or 'none'}\nShorthand: {text}"
        out, provider = self._call_llm(system, user)
        if not out:
            return offline_expand(text), provider
        return out.strip('" '), provider

    def gloss_to_sentence(self, glosses: list[str], glossary: str = "") -> tuple[str, str]:
        raw = " ".join(g.replace("_", " ").lower() for g in glosses if g.strip())
        if not raw:
            return "", "offline-template"
        system = (
            "Convert a sequence of sign-language gloss keywords into ONE clear, natural spoken business sentence. "
            "Keep the exact meaning and any names/dates/numbers from the glosses. Return ONLY the spoken sentence."
        )
        user = f"Glossary: {glossary or 'none'}\nGlosses: {' -> '.join(glosses)}"
        out, provider = self._call_llm(system, user)
        if not out:
            return offline_expand(raw), provider
        return out.strip('" '), provider

    def repair_vsr(self, raw_text: str, last_question: str = "", glossary: str = "") -> tuple[str, str]:
        if not raw_text.strip():
            return "", "offline-template"
        system = (
            "Repair likely lip-reading homophene errors (e.g., p/b/m, f/v, mat/app) using ONLY the conversation "
            "context and glossary. Keep numbers conservative; never guess a higher/different price or date unless "
            "explicitly supported by the glossary. Return ONLY the repaired spoken sentence."
        )
        user = (
            f"Client just asked: {last_question or 'none'}\n"
            f"Glossary: {glossary or 'none'}\n"
            f"Raw lip-reading output: {raw_text}"
        )
        out, provider = self._call_llm(system, user)
        if not out:
            return offline_expand(raw_text), provider
        return out.strip('" '), provider
