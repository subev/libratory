"""Polish written forms → spoken forms, for the engines that read Polish through espeak-ng.

espeak-ng expands digits in Polish but reads abbreviations, the currency and the percent sign
letter by letter ("np." arrives as "en pe"). The text shown and highlighted stays as written —
only what the model is asked to say changes.
"""
import re

# Sentential abbreviations can end a sentence ("...itd. Potem"), so the dot that the expansion
# consumes is written back where it carried the pause.
_SENTENTIAL = {
    "np.": "na przykład",
    "tzn.": "to znaczy",
    "tj.": "to jest",
    "itd.": "i tak dalej",
    "itp.": "i tym podobne",
    "tzw.": "tak zwany",
    "m.in.": "między innymi",
    "pt.": "pod tytułem",
    "zob.": "zobacz",
    "r.": "roku",
    "proc.": "procent",
}

# Prefix abbreviations stand before a noun ("ul. Marszałkowska", "prof. Nowak"), so a dot after
# them is never a sentence end and is simply consumed.
_PREFIX = {
    "ul.": "ulica",
    "al.": "aleja",
    "św.": "święty",
    "prof.": "profesor",
    "dr": "doktor",
    "inż.": "inżynier",
    "mgr": "magister",
    "godz.": "godzina",
    "ok.": "około",
    "tys.": "tysięcy",
    "mln": "milion",
    "wg": "według",
    "pw.": "pod wezwaniem",
    "ur.": "urodzony",
    "zm.": "zmarły",
    "nr": "numer",
}

# 1 złoty, 2 złote, 5 złotych — the noun follows Polish paucal forms; the teens (11–14) are plural.
def _paucal(n: int, one: str, few: str, many: str) -> str:
    if 11 <= n % 100 <= 14:
        return many
    last = n % 10
    if n == 1:
        return one
    if 2 <= last <= 4:
        return few
    return many


_MONEY = re.compile(
    r"(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:,(\d{1,2}))?\s*(?:(tys\.|mln)\s*)?(?:zł|PLN)\b",
    re.IGNORECASE,
)
_PERCENT = re.compile(r"(?<=\d)\s*%(?![\w])")


def _money(m: re.Match) -> str:
    amount = int("".join(m.group(1).split()))
    grosze = int((m.group(2) or "").ljust(2, "0"))
    if m.group(3):
        scale = 1000 if m.group(3).lower() == "tys." else 1_000_000
        amount = amount * scale + grosze * (scale // 100)
        grosze = 0
    zloty = _paucal(amount, "złoty", "złote", "złotych")
    if not grosze:
        return f"{amount} {zloty}"
    groszy = _paucal(grosze, "grosz", "grosze", "groszy")
    return f"{amount} {zloty} {grosze} {groszy}"


def speakable(text: str) -> str:
    text = _MONEY.sub(_money, text)
    for abbrev, spoken in sorted(_SENTENTIAL.items(), key=lambda kv: -len(kv[0])):
        pattern = re.compile(r"(?<![\w])" + re.escape(abbrev) + r"(?![\w])", re.IGNORECASE)
        text = pattern.sub(lambda m, s=spoken: s + ("." if _ends_sentence(m) else ""), text)
    for abbrev, spoken in sorted(_PREFIX.items(), key=lambda kv: -len(kv[0])):
        pattern = re.compile(r"(?<![\w])" + re.escape(abbrev) + r"(?![\w])", re.IGNORECASE)
        text = pattern.sub(spoken, text)
    return _PERCENT.sub(" procent", text)


def _ends_sentence(m: re.Match) -> bool:
    rest = m.string[m.end():]
    return rest == "" or re.match(r"\s+[A-ZĄĆĘŁŃÓŚŹŻ]", rest) is not None
