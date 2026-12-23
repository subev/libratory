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
    "proc.": "procent",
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
    if last == 1:
        return one
    if 2 <= last <= 4:
        return few
    return many


_MONEY = re.compile(r"(\d+)(?:,(\d{1,2}))?\s*(zł|PLN)(?![\w])", re.IGNORECASE)
_PERCENT = re.compile(r"(?<=\d)\s*%(?![\w])")


def _money(m: re.Match) -> str:
    zloty = _paucal(int(m.group(1)), "złoty", "złote", "złotych")
    grosze = m.group(2)
    if not grosze:
        return f"{m.group(1)} {zloty}"
    groszy = _paucal(int(grosze), "grosz", "grosze", "groszy")
    return f"{m.group(1)} {zloty} {int(grosze)} {groszy}"


def speakable(text: str) -> str:
    for abbrev, spoken in sorted(_SENTENTIAL.items(), key=lambda kv: -len(kv[0])):
        pattern = re.compile(r"(?<![\w])" + re.escape(abbrev) + r"(?![\w])", re.IGNORECASE)
        text = pattern.sub(lambda m, s=spoken: s + ("." if _ends_sentence(m) else ""), text)
    for abbrev, spoken in sorted(_PREFIX.items(), key=lambda kv: -len(kv[0])):
        pattern = re.compile(r"(?<![\w])" + re.escape(abbrev) + r"(?![\w])", re.IGNORECASE)
        text = pattern.sub(spoken, text)
    text = _MONEY.sub(_money, text)
    return _PERCENT.sub(" procent", text)


def _ends_sentence(m: re.Match) -> bool:
    rest = m.string[m.end():]
    return rest == "" or re.match(r"\s+[A-ZĄĆĘŁŃÓŚŹŻ]", rest) is not None
